"""Turn the out/Release build into a self-contained Hydra.app for distribution.

Writes .local/release/<version>/: Hydra.app, symbols/ (dSYMs) and release.json.
The app is unsigned; release.py signs, notarizes and uploads a copy."""
import datetime
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess

from common import CHECKOUT, LOCAL, MANIFEST, RELEASE_OUT, REPO_ROOT, ROOT, built_app, run
from signing import MACH_O
import sparkle

RELEASES = LOCAL / "release"
AGENTS = "Contents/Resources/hydra-agents"
# Compiled out by hydra_dev_ui = false; see tests/test_dev_ui_flag.py.
DEVELOPMENT_STRINGS = (b"hydra-ui-dir", b"hydra-agent-runtime", b"127.0.0.1:4310",
                       b"hydraTestExternalLink")
SYSTEM_LIBRARIES = ("/usr/lib/", "/System/Library/")
RELATIVE_LIBRARIES = ("@rpath/", "@loader_path/", "@executable_path/")


def git(*args):
    return subprocess.check_output(["git", *args], cwd=REPO_ROOT, text=True).strip()


def release_info(allow_dirty=False):
    """The product version, plus a build number that grows with main's history."""
    version = json.loads((ROOT / "config/release.json").read_text())["version"]
    if not re.fullmatch(r"(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}", version):
        raise RuntimeError(f"config/release.json version must be MAJOR.MINOR.PATCH, not {version!r}")
    if git("rev-parse", "--is-shallow-repository") != "false":
        raise RuntimeError("A shallow clone has no reliable build number; fetch the full history")
    dirty = bool(git("status", "--porcelain"))
    if dirty and not allow_dirty:
        raise RuntimeError("Commit your changes before a release build, or pass --allow-dirty for a test build")
    return {"version": version, "build": git("rev-list", "--count", "HEAD"),
            "commit": git("rev-parse", "HEAD") + ("-dirty" if dirty else ""),
            "chromium": MANIFEST["revision"]}


def stamp(app, info):
    """Set the outer app's identity. Chromium reads its own version from the framework."""
    path = app / "Contents/Info.plist"
    plist = plistlib.loads(path.read_bytes())
    plist.update({"CFBundleShortVersionString": info["version"], "CFBundleVersion": info["build"],
                  "HydraCommit": info["commit"],
                  # Profile folder in ~/Library/Application Support; Chromium's default is "Chromium".
                  "CrProductDirName": "Hydra",
                  **sparkle.info_plist(json.loads((ROOT / "config/release.json").read_text())["repository"])})
    path.write_bytes(plistlib.dumps(plist))


def files(app):
    for directory, names, members in os.walk(app):
        for name in names + members:
            path = Path(directory, name)
            if path.is_symlink() or path.is_file():
                yield path


def is_mach_o(path):
    with path.open("rb") as handle:
        return handle.read(4) in MACH_O


def contains(path, needles, chunk=1 << 24):
    """Return the needles present in a file, without loading it whole."""
    found, tail, overlap = set(), b"", max(map(len, needles)) - 1
    with path.open("rb") as handle:
        while True:
            block = handle.read(chunk)
            if not block:
                return found
            data = tail + block
            found.update(needle for needle in needles if needle in data)
            tail = data[-overlap:] if overlap else b""


def linked_libraries(binary):
    """Libraries the binary loads, without a dylib's own install name."""
    # -m: a name such as "Hydra Helper (Renderer)" is not archive(member) syntax.
    linked = subprocess.check_output(["otool", "-m", "-L", str(binary)], text=True)
    own = subprocess.check_output(["otool", "-m", "-D", str(binary)], text=True).splitlines()[1:]
    return [name for name in re.findall(r"^\s+(\S.*?) \(compatibility", linked, re.M) if name not in own]


def private_paths():
    """Folders of this machine that must not appear in a published app."""
    return {str(path).encode() for path in (REPO_ROOT, CHECKOUT.resolve(), Path.home())}


def problems(app, private=None):
    """Everything that would break the app, or expose this machine, elsewhere."""
    private, root, found = private or private_paths(), app.resolve(), []
    members = list(files(app))
    bundled = {path.name for path in members}
    for path in members:
        name = path.relative_to(app)
        if path.is_symlink():
            target = path.resolve()
            if os.path.isabs(os.readlink(path)) or root not in target.parents or not target.exists():
                found.append(f"{name}: symlink leaves the app or is broken ({os.readlink(path)})")
            continue
        for value in sorted(contains(path, private)):
            found.append(f"{name}: contains the local path {value.decode()}")
        if not is_mach_o(path):
            continue
        for library in linked_libraries(path):
            # A component build links @rpath libraries that stay behind in out/.
            inside = library.startswith(RELATIVE_LIBRARIES) and Path(library).name in bundled
            if not inside and not library.startswith(SYSTEM_LIBRARIES):
                found.append(f"{name}: links to {library}")
        if AGENTS not in str(name):
            for value in sorted(contains(path, DEVELOPMENT_STRINGS)):
                found.append(f"{name}: contains development code ({value.decode()})")
    for name in ("node", "worker.mjs", "npm/bin/npm-cli.js"):
        if not (app / AGENTS / name).is_file():
            found.append(f"{AGENTS}/{name}: missing")
    for name in ("Sparkle", "Autoupdate", "Updater.app"):
        if not (app / sparkle.FRAMEWORK / name).exists():
            found.append(f"{sparkle.FRAMEWORK}/{name}: missing")
    return found


def uuids(path):
    output = subprocess.check_output(["dwarfdump", "--uuid", str(path)], text=True)
    return set(re.findall(r"^UUID: (\S+)", output, re.M))


def copy_symbols(app, out, destination):
    """Archive dSYMs, checking that they symbolicate the code being shipped."""
    shipped = {path: uuids(path) for path in files(app) if not path.is_symlink() and is_mach_o(path)}
    wanted, known = set().union(*shipped.values()), set()
    for bundle in sorted(out.glob("*.dSYM")):
        # Build tools leave dSYMs here too; keep only those for bundled code.
        if found := uuids(bundle) & wanted:
            run(["cp", "-cR", bundle, destination / bundle.name], label="release-symbols")
            known |= found
    for binary in [app / "Contents/MacOS" / app.stem,
                   *app.glob("Contents/Frameworks/*.framework/Versions/Current/* Framework")]:
        if not uuids(binary) <= known:
            raise RuntimeError(f"No matching dSYM in {out} for {binary.name}")


def publishable(directory, info):
    """A finished version keeps its app and symbols; later commits need a new version."""
    record = directory / "release.json"
    if not record.exists():
        return
    commit = json.loads(record.read_text())["commit"]
    if not commit.endswith("-dirty") and commit != info["commit"]:
        raise RuntimeError(f"{info['version']} was already packaged from {commit[:12]}. Raise the version in "
                           f"config/release.json, or delete {directory} if it was never published")


def unchanged(before, after):
    """A merge during a long build must not label the app with a commit it lacks."""
    if before != after:
        raise RuntimeError(f"The source moved from {before['commit'][:12]} to {after['commit'][:12]} "
                           "during the build; run it again")


def package(allow_dirty=False, built=None):
    """Package out/Release. `built` is release_info() from before it was compiled."""
    info = release_info(allow_dirty)
    unchanged(built or info, info)
    source, binary = built_app(RELEASE_OUT)
    if not binary.is_file():
        raise RuntimeError("No release build; run configure --release and build --release first")
    target = RELEASES / info["version"]
    publishable(target, info)
    staging = RELEASES / f".{info['version']}.partial"
    shutil.rmtree(staging, ignore_errors=True)
    (staging / "symbols").mkdir(parents=True)
    app = staging / source.name
    run(["cp", "-cR", source, app], label="release-copy")
    shutil.rmtree(app / AGENTS, ignore_errors=True)
    run(["node", ROOT.parent / "agents/tools/build.mjs", "--package", app / AGENTS, "--release"],
        label="release-agents")
    sparkle.embed(app)
    stamp(app, info)
    found = problems(app)
    if found:
        raise RuntimeError("Hydra.app is not self-contained:\n  " + "\n  ".join(found[:40]) +
                           (f"\n  …and {len(found) - 40} more" if len(found) > 40 else ""))
    copy_symbols(app, RELEASE_OUT, staging / "symbols")
    unchanged(info, release_info(allow_dirty))
    (staging / "release.json").write_text(json.dumps({
        **info, "packaged_at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
    }, indent=2) + "\n")
    shutil.rmtree(target, ignore_errors=True)
    staging.rename(target)
    print(f"Hydra {info['version']} ({info['build']}, {info['commit'][:12]}):", target / source.name)
    return target / source.name

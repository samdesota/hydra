"""Sign, notarize and package a release, then hand it to GitHub as a draft.

Each step records its result in .local/release/<version>/dist/state.json. A rerun
skips steps whose outputs are still intact, so a failure never costs a rebuild."""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile
import urllib.request

import release_sign as signer
from common import LOCAL, REPO_ROOT, ROOT, environment, run
from release_package import RELEASES, git
from shared_build_state import atomic_json

APP = "Hydra.app"
NOTARY_PROFILE = "hydra-notary"
SPARKLE_ACCOUNT = "hydra"
SPARKLE_VERSION = "2.11.1"
SPARKLE_SHA256 = "d1ab0b72bb04127d1bc3c530a65521a69399149c772d18937e4b5a18a73ade98"
SPARKLE_URL = ("https://github.com/sparkle-project/Sparkle/releases/download/"
               f"{SPARKLE_VERSION}/Sparkle-{SPARKLE_VERSION}.tar.xz")
DMG_BACKGROUND = ROOT / "config/dmg-background.tiff"


def settings():
    return json.loads((ROOT / "config/release.json").read_text())


def output(command, label):
    """Run with the usual log, and return what the command printed."""
    text = run(command, label=label).read_text()
    return text.split("\n", 1)[1].rsplit("\nHYDRA_EXIT_CODE=", 1)[0].strip()


def output_json(command, label):
    text = output(command, label)
    try:
        return json.loads(text[text.index("{"):text.rindex("}") + 1])
    except ValueError:
        raise RuntimeError(f"{label} did not return JSON: {text[:200]}") from None


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


# --- Preflight -------------------------------------------------------------

def sparkle_tool(name="sign_update"):
    """Sparkle's signing tools, from a pinned release checked before it is unpacked."""
    directory = LOCAL / "tools" / f"sparkle-{SPARKLE_VERSION}"
    if not (directory / "bin" / name).is_file():
        directory.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=directory.parent) as temp:
            archive, unpacked = Path(temp, "sparkle.tar.xz"), Path(temp, "sparkle")
            print("Downloading", SPARKLE_URL, flush=True)
            with urllib.request.urlopen(SPARKLE_URL, timeout=60) as response, archive.open("wb") as handle:
                shutil.copyfileobj(response, handle)
            if sha256(archive) != SPARKLE_SHA256:
                raise RuntimeError("The Sparkle download does not match its pinned SHA-256")
            unpacked.mkdir()
            run(["tar", "-xf", archive, "-C", unpacked], label="release-sparkle")
            shutil.rmtree(directory, ignore_errors=True)
            unpacked.rename(directory)
    return directory / "bin" / name


def tag_commit(tag, remote=False):
    """The commit a tag names, or None."""
    if remote:
        # The peeled ^{} line, present for annotated tags, sorts last.
        lines = git("ls-remote", "origin", f"refs/tags/{tag}", f"refs/tags/{tag}^{{}}").splitlines()
        return lines[-1].split()[0] if lines else None
    shown = subprocess.run(["git", "rev-parse", "--verify", "--quiet", f"refs/tags/{tag}^{{commit}}"],
                           cwd=REPO_ROOT, stdout=subprocess.PIPE, text=True)
    return shown.stdout.strip() or None


def on_origin_main(commit):
    return subprocess.run(["git", "merge-base", "--is-ancestor", commit, "origin/main"], cwd=REPO_ROOT,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def check_source(tag, commit):
    if git("branch", "--show-current") != "main":
        raise RuntimeError("Release from the main branch")
    if git("status", "--porcelain"):
        raise RuntimeError("Commit or remove your changes before a release")
    git("fetch", "--quiet", "origin", "main")
    if not on_origin_main(commit):
        raise RuntimeError(f"{commit[:12]} is not on origin/main; push it first")
    for where, found in (("locally", tag_commit(tag)), ("on origin", tag_commit(tag, remote=True))):
        if found and found != commit:
            raise RuntimeError(f"Tag {tag} already exists {where}, at {found[:12]}")


def check_identity(team):
    """Sign a scratch binary, so a Keychain prompt appears now and not after the build."""
    identity = signer.find_identity(team, os.environ.get("HYDRA_DEVELOPER_ID"))
    with tempfile.TemporaryDirectory() as temp:
        trial = Path(temp, "trial")
        shutil.copyfile("/usr/bin/true", trial)
        trial.chmod(0o755)
        signer.codesign(trial, identity)
        signer.verify(trial, team)


def check_sparkle():
    tool = sparkle_tool()
    with tempfile.TemporaryDirectory() as temp:
        trial = Path(temp, "trial.zip")
        trial.write_bytes(b"hydra")
        sparkle_signature(trial, tool)


def check_tools():
    # npm has an unrelated create-dmg with other options; this one prints its name.
    found = shutil.which("create-dmg", path=environment()["PATH"])
    if not found or "create-dmg" not in subprocess.run([found, "--version"], stdout=subprocess.PIPE,
                                                        text=True).stdout:
        raise RuntimeError("Install create-dmg: brew install create-dmg")
    for path in (DMG_BACKGROUND, signer.CHROMIUM_ENTITLEMENTS / "app-entitlements.plist"):
        if not path.is_file():
            raise RuntimeError(f"Missing {path}")


def check_github(repository):
    if output(["gh", "api", f"repos/{repository}", "--jq", ".permissions.push"], "release-github") != "true":
        raise RuntimeError(f"gh is not signed in with write access to {repository}")


def preflight(tag, commit, config):
    """Report every missing prerequisite at once, before hours of building."""
    checks = {
        "Source": lambda: check_source(tag, commit),
        "Developer ID": lambda: check_identity(config["team_id"]),
        "Notarization": lambda: run(["xcrun", "notarytool", "history", "--keychain-profile", NOTARY_PROFILE],
                                    label="release-notary-profile"),
        "Sparkle key": check_sparkle,
        "Tools": check_tools,
        "GitHub": lambda: check_github(config["repository"]),
    }
    failed = []
    for name, check in checks.items():
        try:
            check()
        except (RuntimeError, OSError, subprocess.CalledProcessError) as error:
            failed.append(f"{name}: {error}")
    if failed:
        raise RuntimeError("Not ready to release (setup is in packages/browser/README.md):\n  " +
                           "\n  ".join(failed))


# --- Steps -----------------------------------------------------------------

class Release:
    def __init__(self, directory, config):
        record = json.loads((directory / "release.json").read_text())
        self.source, self.config, self.record = directory / APP, config, record
        self.version, self.tag, self.commit = record["version"], "v" + record["version"], record["commit"]
        self.dist = directory / "dist"
        self.app = self.dist / APP
        self.dmg = self.dist / f"Hydra-{self.version}.dmg"
        self.zip = self.dist / f"Hydra-{self.version}.zip"
        self.manifest = self.dist / "release.json"
        self.state_path = self.dist / "state.json"
        self.state = json.loads(self.state_path.read_text()) if self.state_path.exists() else {}
        self.state.setdefault("steps", {})
        self.state.setdefault("submissions", {})
        self.save()

    def save(self):
        atomic_json(self.state_path, self.state)

    def steps(self):
        """(name, action, still valid?) in order. An action returns what its check needs."""
        def signed(path):
            return lambda saved: path.exists() and signer.intact(path) and signer.cdhash(path) == saved["cdhash"]

        def stapled(path):
            return lambda saved: subprocess.run(["xcrun", "stapler", "validate", str(path)],
                                                stdout=subprocess.DEVNULL).returncode == 0
        return [
            ("sign", self.sign, signed(self.app)),
            ("check", self.check, lambda saved: True),
            ("notarize-app", lambda: self.notarize(self.app), stapled(self.app)),
            ("zip", self.make_zip, lambda saved: self.zip.is_file() and sha256(self.zip) == saved["sha256"]),
            ("dmg", self.make_dmg, signed(self.dmg)),
            ("notarize-dmg", lambda: self.notarize(self.dmg), stapled(self.dmg)),
        ]

    def run(self):
        steps = self.steps()
        for index, (name, action, valid) in enumerate(steps):
            saved = self.state["steps"].get(name)
            if saved is not None and valid(saved):
                print(f"[{name}] already done", flush=True)
                continue
            print(f"[{name}]", flush=True)
            # Later outputs were made from the one about to be replaced.
            for later, _, _ in steps[index:]:
                self.state["steps"].pop(later, None)
            self.save()
            self.state["steps"][name] = action() or {}
            self.save()
        self.write_manifest()

    def sign(self):
        identity = signer.find_identity(self.config["team_id"], os.environ.get("HYDRA_DEVELOPER_ID"))
        shutil.rmtree(self.app, ignore_errors=True)
        run(["cp", "-cR", self.source, self.app], label="release-copy")
        signer.sign(self.app, identity)
        signer.verify(self.app, self.config["team_id"])
        return {"cdhash": signer.cdhash(self.app)}

    def check(self):
        """Prove the signed app runs before spending time on notarization."""
        signer.check_agent_runtime(self.app)
        run(["node", ROOT / "tools/smoke.mjs", "--release"], label="release-smoke",
            env={**environment(), "HYDRA_TEST_BINARY": str(self.app / "Contents/MacOS/Hydra")})
        if not signer.intact(self.app):
            raise RuntimeError("Running Hydra changed its own bundle, which breaks its signature")

    def notarize(self, path):
        """Submit once per signed content; an interrupted wait continues the same submission."""
        key, submissions = signer.cdhash(path), self.state["submissions"]
        profile = ["--keychain-profile", NOTARY_PROFILE]
        if key not in submissions:
            with tempfile.TemporaryDirectory(dir=self.dist) as temp:
                upload = path
                if path.is_dir():
                    upload = Path(temp, path.stem + ".zip")
                    run(["ditto", "-c", "-k", "--keepParent", path, upload], label="release-notary-zip")
                submissions[key] = output_json(["xcrun", "notarytool", "submit", upload, *profile,
                                                "--output-format", "json"], "release-notary-submit")["id"]
            self.save()
        submission = submissions[key]
        try:
            run(["xcrun", "notarytool", "wait", submission, *profile, "--timeout", "2h"], label="release-notary-wait")
        except RuntimeError:
            pass  # The status below tells a rejection from a lost connection.
        status = output_json(["xcrun", "notarytool", "info", submission, *profile,
                              "--output-format", "json"], "release-notary-info")["status"]
        if status == "In Progress":
            raise RuntimeError(f"Apple is still checking {path.name}; run the release again to keep waiting")
        if status != "Accepted":
            submissions.pop(key)
            self.save()
            log = run(["xcrun", "notarytool", "log", submission, *profile], label="release-notary-log")
            raise RuntimeError(f"Apple did not notarize {path.name} ({status}); see {log}")
        run(["xcrun", "stapler", "staple", path], label="release-staple")
        run(["xcrun", "stapler", "validate", path], label="release-staple")
        kind = (["--type", "execute"] if path.is_dir() else
                ["--type", "open", "--context", "context:primary-signature"])
        run(["spctl", "--assess", "--verbose=2", *kind, path], label="release-gatekeeper")
        return {"submission": submission}

    def make_zip(self):
        self.zip.unlink(missing_ok=True)
        run(["ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", self.app, self.zip], label="release-zip")
        return {"sha256": sha256(self.zip), "signature": sparkle_signature(self.zip, sparkle_tool())}

    def make_dmg(self):
        identity = signer.find_identity(self.config["team_id"], os.environ.get("HYDRA_DEVELOPER_ID"))
        self.dmg.unlink(missing_ok=True)
        with tempfile.TemporaryDirectory(dir=self.dist) as temp:
            run(["cp", "-cR", self.app, Path(temp, APP)], label="release-copy")
            run(["create-dmg", "--volname", "Hydra", "--background", DMG_BACKGROUND,
                 "--window-size", "640", "400", "--icon-size", "128", "--text-size", "13",
                 "--icon", APP, "170", "190", "--hide-extension", APP, "--app-drop-link", "470", "190",
                 # HFS+, the default, adds Finder metadata that breaks the app's strict signature.
                 "--filesystem", "APFS", "--format", "ULMO", "--no-internet-enable", self.dmg, temp], label="release-dmg")
        self.verify_dmg_contents()
        signer.codesign(self.dmg, identity)
        signer.verify(self.dmg, self.config["team_id"])
        return {"cdhash": signer.cdhash(self.dmg)}

    def verify_dmg_contents(self):
        """Copying into an image can damage a signature that is valid outside it."""
        with tempfile.TemporaryDirectory() as mount:
            run(["hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, self.dmg],
                label="release-dmg")
            try:
                signer.verify(Path(mount, APP), self.config["team_id"])
            finally:
                run(["hdiutil", "detach", "-force", mount], label="release-dmg")

    def write_manifest(self):
        info = plistlib.loads((self.app / "Contents/Info.plist").read_bytes())
        for key, name in (("version", "CFBundleShortVersionString"), ("build", "CFBundleVersion"),
                          ("commit", "HydraCommit")):
            if info.get(name) != self.record[key]:
                raise RuntimeError(f"Hydra.app says {name} is {info.get(name)}, not {self.record[key]}")

        def described(path):
            return {"name": path.name, "size": path.stat().st_size, "sha256": sha256(path)}
        self.manifest.write_text(json.dumps({
            "version": self.version, "build": self.record["build"], "commit": self.commit,
            "chromium": self.record["chromium"], "minimum_macos": info["LSMinimumSystemVersion"],
            "architecture": "arm64", "dmg": described(self.dmg),
            "update": {**described(self.zip), "sparkle_signature": self.state["steps"]["zip"]["signature"]},
        }, indent=2) + "\n")

    # --- GitHub ------------------------------------------------------------

    def find_release(self):
        """Drafts have no tag yet, so they are only visible in the full list."""
        listed = output(["gh", "api", "--paginate", f"repos/{self.config['repository']}/releases?per_page=100",
                         "--jq", ".[] | {id, tag_name, draft, target_commitish, html_url, "
                                 "assets: [.assets[] | {name, digest, state}]} | tojson"], "release-github")
        found = [item for item in map(json.loads, listed.splitlines()) if item["tag_name"] == self.tag]
        if len(found) > 1:
            raise RuntimeError(f"GitHub has several releases for {self.tag}; delete the extra drafts")
        return found[0] if found else None

    def upload(self):
        repository = ["--repo", self.config["repository"]]
        release = self.find_release()
        if not release:
            run(["gh", "release", "create", self.tag, *repository, "--draft", "--target", self.commit,
                 "--title", f"Hydra {self.version}", "--generate-notes"], label="release-draft")
            release = self.find_release()
            if not release:
                raise RuntimeError(f"GitHub does not list the new draft for {self.tag} yet; run the release again")
        if not release["draft"]:
            raise RuntimeError(f"{self.tag} is already published; raise the version in config/release.json")
        if release["target_commitish"] != self.commit:
            run(["gh", "release", "edit", self.tag, *repository, "--draft", "--target", self.commit],
                label="release-draft")
        wanted = {path.name: (path, "sha256:" + sha256(path)) for path in (self.dmg, self.zip, self.manifest)}

        def missing(current):
            ready = {item["name"]: item["digest"] for item in current["assets"] if item["state"] == "uploaded"}
            return [path for name, (path, digest) in wanted.items() if ready.get(name) != digest]
        if stale := missing(release):
            run(["gh", "release", "upload", self.tag, *repository, "--clobber", *stale], label="release-upload")
            release = self.find_release()
            if not release or missing(release):
                raise RuntimeError("GitHub's copies differ from the local files; run the release again")
        print("Draft release:", release["html_url"])

    def push_tag(self):
        if not tag_commit(self.tag):
            run(["git", "tag", "-a", self.tag, "-m", f"Hydra {self.version}", self.commit],
                cwd=REPO_ROOT, label="release-tag")
        if tag_commit(self.tag) != self.commit:
            raise RuntimeError(f"Tag {self.tag} does not name {self.commit[:12]}")
        run(["git", "push", "origin", f"refs/tags/{self.tag}"], cwd=REPO_ROOT, label="release-tag")


def sparkle_signature(path, tool):
    account = ["--account", SPARKLE_ACCOUNT]
    signature = output([tool, *account, "-p", path], "release-sparkle")
    if not re.fullmatch(r"[A-Za-z0-9+/]{86}==", signature):
        raise RuntimeError(f"Sparkle did not sign {path.name}: {signature[:200]}")
    run([tool, *account, "--verify", path, signature], label="release-sparkle")
    return signature


@contextlib.contextmanager
def release_lock():
    RELEASES.mkdir(parents=True, exist_ok=True)
    with (RELEASES / ".lock").open("a") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("Another release is running") from None
        yield


def packaged_commit(directory):
    """The commit of a finished, publishable package, or None if a build is needed."""
    record = directory / "release.json"
    if not record.is_file() or not (directory / APP).is_dir():
        return None
    commit = json.loads(record.read_text())["commit"]
    return None if commit.endswith("-dirty") else commit


def release(version, build, draft_only=False):
    """build() must leave a package of HEAD in RELEASES/version."""
    config = settings()
    if version != config["version"]:
        raise RuntimeError(f"config/release.json says {config['version']}, not {version}; commit the new version first")
    directory, tag = RELEASES / version, "v" + version
    with release_lock():
        head, commit = git("rev-parse", "HEAD"), packaged_commit(directory)
        started = (directory / "dist/state.json").exists()
        if commit and commit != head and not started:
            raise RuntimeError(f"{version} was packaged from {commit[:12]}, but main is at {head[:12]}. "
                               f"Raise the version, or delete {directory} if it was never published")
        if commit and commit == tag_commit(tag, remote=True):
            print(f"{tag} is already released from {commit[:12]}")
            return
        preflight(tag, commit or head, config)
        if commit:
            print(f"Using the existing {version} build of {commit[:12]}" +
                  (f" (main is now at {head[:12]})" if commit != head else ""), flush=True)
        else:
            build()
            if packaged_commit(directory) != head:
                raise RuntimeError(f"The build did not package {head[:12]}")
        current = Release(directory, config)
        current.run()
        current.upload()
        if draft_only:
            print(f"Test the draft, then run the same command without --draft-only to push {tag}")
            return
        current.push_tag()
        print(f"Pushed {tag}; GitHub publishes the release")

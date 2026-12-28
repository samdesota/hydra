"""Developer ID signing for the distributed app, with the hardened runtime.

Development signing (signing.py) keeps whatever entitlements a binary has. A
release chooses them, because the bundled Node ships with one Apple rejects."""
import os
from pathlib import Path
import plistlib
import re
import subprocess
import tempfile
import time

from common import ROOT, SRC, run
from release_package import AGENTS, files, is_mach_o
from signing import signing_targets
import sparkle

NODE_ENTITLEMENTS = ROOT / "config/node-entitlements.plist"
CHROMIUM_ENTITLEMENTS = SRC / "chrome/app"
IDENTIFIER_PREFIX = "dev.hydra.Hydra."
# Lets a debugger attach. Notarization refuses it.
DEBUG_ENTITLEMENT = "com.apple.security.get-task-allow"


def find_identity(team, chosen=None):
    """The SHA-1 of the team's Developer ID; names are ambiguous with several certificates."""
    listed = subprocess.check_output(["security", "find-identity", "-v", "-p", "codesigning"], text=True)
    found = sorted(set(re.findall(
        r'\b([0-9A-F]{40}) "Developer ID Application: [^"]*\(' + re.escape(team) + r'\)"', listed)))
    if chosen:
        found = [sha for sha in found if sha == chosen.upper()]
    if not found:
        raise RuntimeError(f"No Developer ID Application certificate for team {team} in your Keychain")
    if len(found) > 1:
        raise RuntimeError("Several Developer ID certificates match; set HYDRA_DEVELOPER_ID to one of: " +
                           ", ".join(found))
    return found[0]


def current_entitlements(path):
    shown = subprocess.run(["codesign", "-d", "--entitlements", "-", "--xml", str(path)],
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    return plistlib.loads(shown.stdout) if shown.returncode == 0 and shown.stdout.strip() else {}


def entitlements(target, app):
    """What the signed target may do: Chromium's own choices, ours for Node, else the vendor's."""
    if target == app:
        return plistlib.loads((CHROMIUM_ENTITLEMENTS / "app-entitlements.plist").read_bytes())
    if target == app / AGENTS / "node":
        return plistlib.loads(NODE_ENTITLEMENTS.read_bytes())
    helper = re.search(r"\((?:\w+ )?(Renderer|GPU)\)\.app$", target.name)
    if helper:
        name = f"helper-{helper.group(1).lower()}-entitlements.plist"
        return plistlib.loads((CHROMIUM_ENTITLEMENTS / name).read_bytes())
    if app / sparkle.FRAMEWORK in target.parents:
        # Its helpers need none; Autoupdate's vendor signature claims a restricted one.
        return {}
    # Codex and Claude need their JIT entitlements after our signature replaces theirs.
    kept = current_entitlements(target)
    kept.pop(DEBUG_ENTITLEMENT, None)
    restricted = [key for key in kept if not key.startswith("com.apple.security.")]
    if restricted:
        # macOS kills code that claims these without a provisioning profile.
        raise RuntimeError(f"{target.name} has entitlements Hydra cannot grant: {', '.join(restricted)}")
    return kept


def identifier_options(target):
    """A stable name for loose code; bundles and disk images already have one."""
    if target.is_dir() or target.suffix == ".dmg":
        return []
    shown = subprocess.run(["codesign", "-dv", str(target)], stdout=subprocess.DEVNULL,
                           stderr=subprocess.PIPE, text=True).stderr
    if re.search(r"^TeamIdentifier=(?!not set)", shown, re.M):
        return ["--preserve-metadata=identifier"]
    # The linker's own signature names code after its UUID, which changes with every build.
    return ["--identifier", IDENTIFIER_PREFIX + target.name]


def codesign(target, identity, claims=None, attempts=3):
    command = ["codesign", "--force", "--sign", identity, "--timestamp", "--options", "runtime",
               *identifier_options(target)]
    with tempfile.TemporaryDirectory(prefix="hydra-entitlements-") as temp:
        if claims:
            path = Path(temp, "entitlements.plist")
            path.write_bytes(plistlib.dumps(claims))
            command += ["--entitlements", path]
        for attempt in range(1, attempts + 1):
            try:
                return run([*command, target], label="release-sign")
            except RuntimeError:
                # Apple's timestamp server refuses the odd request in a long series.
                if attempt == attempts:
                    raise
                time.sleep(5 * attempt)


def sign(app, identity):
    # codesign refuses Finder metadata, and nothing in our own build needs attributes.
    run(["xattr", "-cr", app], label="release-sign-metadata")
    for target in signing_targets(app):
        codesign(target, identity, entitlements(target, app))


def verify(path, team):
    run(["codesign", "--verify", "--deep", "--strict", "--verbose=2", "-R",
         f'=anchor apple generic and certificate leaf[subject.OU] = "{team}"', path], label="release-verify")


def cdhash(path):
    """Identifies signed content. Unlike a file hash, stapling a ticket does not change it."""
    shown = subprocess.run(["codesign", "-d", "--verbose=4", str(path)], stdout=subprocess.DEVNULL,
                           stderr=subprocess.PIPE, text=True)
    found = re.search(r"^CDHash=(\w+)", shown.stderr, re.M)
    return found.group(1) if found else None


def intact(path):
    return subprocess.run(["codesign", "--verify", "--deep", "--strict", str(path)],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def check_agent_runtime(app):
    """Start everything the worker runs: the hardened runtime breaks code only when it executes."""
    agents = app / AGENTS
    node = agents / "node"
    # A minimal module: WebAssembly needs the JIT entitlement as much as JavaScript does.
    run([node, "-e", "new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0));"
         "let n=0;for(let i=0;i<1e7;i++)n+=i%7;console.log('node',process.version,n)"], label="release-check")
    for module in sorted(files(agents)):
        if module.is_symlink() or not is_mach_o(module):
            continue
        name = str(module.relative_to(agents))
        if module.suffix == ".node" and "x64" not in name:
            run([node, "-e", "process.dlopen({exports:{}},process.argv[1])", module], label="release-check")
        elif module.name in ("codex", "claude", "esbuild", "rg") and os.access(module, os.X_OK):
            run([module, "--version"], label="release-check")

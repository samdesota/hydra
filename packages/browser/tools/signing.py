"""Persistent, opt-in certificate signing for local macOS builds."""
from stage_timing import measured, stage
import json
import re
import plistlib
import hashlib
import shutil
from pathlib import Path
import subprocess

from common import APP_LAYOUTS, LOCAL, OUT, built_app, run

CONFIG = LOCAL / "signing.json"
SIGNED_DIR = Path.home() / "Library/Caches/Hydra/Development"
STATE = SIGNED_DIR / "signing-state.json"
MACH_O = {b"\xfe\xed\xfa\xce", b"\xce\xfa\xed\xfe", b"\xfe\xed\xfa\xcf", b"\xcf\xfa\xed\xfe",
          b"\xca\xfe\xba\xbe", b"\xbe\xba\xfe\xca", b"\xca\xfe\xba\xbf", b"\xbf\xba\xfe\xca"}


def configure_identity(identity):
    if not re.fullmatch(r"[0-9A-Fa-f]{40}", identity):
        raise RuntimeError("Use a certificate SHA-1 from security find-identity -v -p codesigning")
    identity = identity.upper()
    available = subprocess.check_output(["security", "find-identity", "-v", "-p", "codesigning"], text=True)
    if not re.search(r"\b" + identity + r"\b", available):
        raise RuntimeError("Signing certificate and private key are not available in your Keychain")
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    CONFIG.write_text(json.dumps({"identity": identity}, indent=2) + "\n")
    print("Saved local signing identity:", identity)


def signing_targets(app):
    """Sign nested executables first, then containing bundles, without --deep."""
    files, bundles = [], []
    for item in app.rglob("*"):
        if item.is_symlink():
            continue
        if item.is_dir() and item.suffix in (".app", ".framework", ".xpc", ".appex"):
            bundles.append(item)
        elif item.is_file():
            with item.open("rb") as handle:
                if handle.read(4) in MACH_O:
                    files.append(item)
    bundle_executables = set()
    for bundle in [app, *bundles]:
        info = bundle / ("Resources/Info.plist" if bundle.suffix == ".framework" else "Contents/Info.plist")
        with info.open("rb") as handle:
            executable = plistlib.load(handle)["CFBundleExecutable"]
        location = bundle / executable if bundle.suffix == ".framework" else bundle / "Contents/MacOS" / executable
        bundle_executables.add(location.resolve())
    files = [item for item in files if item.resolve() not in bundle_executables]
    return sorted(files) + sorted(bundles, key=lambda item: (-len(item.parts), str(item))) + [app]


def refresh_library_links():
    """Keep component libraries reachable when the checkout moves."""
    for library in OUT.glob("*.dylib"):
        destination = SIGNED_DIR / library.name
        if destination.is_symlink():
            if destination.readlink() == library:
                continue
            destination.unlink()
        elif destination.exists():
            raise RuntimeError("Refusing to replace non-symlink: " + str(destination))
        destination.symlink_to(library)


@measured("legacy.prepare-signature")
def sign_if_configured():
    source_app = built_app(OUT)[0]
    if not CONFIG.exists():
        return source_app
    app = SIGNED_DIR / source_app.name
    identity = json.loads(CONFIG.read_text()).get("identity", "")
    if not re.fullmatch(r"[0-9A-F]{40}", identity):
        raise RuntimeError("Invalid local signing identity; run hydra.py signing CERTIFICATE_SHA1")
    if not source_app.exists():
        raise RuntimeError("Build Hydra before signing it")
    # Stat-based source fingerprint avoids recopying the app for UI-only edits.
    source = [(str(item.relative_to(source_app)), item.lstat().st_size,
               item.lstat().st_mtime_ns) for item in sorted(source_app.rglob("*"))
              if item.is_file() or item.is_symlink()]
    fingerprint = hashlib.sha256(json.dumps(source).encode()).hexdigest()
    previous = json.loads(STATE.read_text()) if STATE.exists() else {}
    # UI-only development does not alter the app bundle. Avoid signing it again.
    with stage('legacy.verify-signature'):
        verified = subprocess.run(["codesign", "--verify", "--deep", "--strict", "-R",
                                   "=certificate leaf = H\"" + identity + "\"", str(app)],
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if verified.returncode == 0 and previous == {"source": fingerprint, "identity": identity}:
        refresh_library_links()
        print("Hydra signature is current")
        return app
    running = subprocess.check_output(["ps", "-axo", "comm"], text=True).splitlines()
    if any(str(SIGNED_DIR / bundle / executable) in (line.strip() for line in running)
           for bundle, executable in APP_LAYOUTS):
        raise RuntimeError("Quit Hydra before replacing its signed development build")
    SIGNED_DIR.mkdir(parents=True, exist_ok=True)
    # Only replace our generated app, not profiles or signing credentials.
    # Keep one signed app: drop a stale copy built under the other name.
    for bundle, _ in APP_LAYOUTS:
        if (SIGNED_DIR / bundle).exists() and not (SIGNED_DIR / bundle).is_symlink():
            shutil.rmtree(SIGNED_DIR / bundle)
    run(["cp", "-cR", source_app, app], label="sign-copy")
    # Component builds load their development dylibs beside the app bundle.
    refresh_library_links()
    # Finder metadata in generated bundles is rejected by codesign. Preserve
    # all other attributes, including quarantine; remove only these two.
    for attribute in ("com.apple.FinderInfo", "com.apple.ResourceFork"):
        run(["xattr", "-r", "-d", attribute, app], label="sign-metadata")
    for target in signing_targets(app):
        if target.is_dir():
            for attribute in ("com.apple.FinderInfo", "com.apple.ResourceFork"):
                run(["xattr", "-r", "-d", attribute, target], label="sign-metadata")
        run(["codesign", "--force", "--sign", identity, "--timestamp=none",
             "--preserve-metadata=identifier,entitlements", target], label="sign")
    run(["codesign", "--verify", "--deep", "--strict", "--verbose=2", "-R",
         "=certificate leaf = H\"" + identity + "\"", app], label="verify-signature")

    STATE.write_text(json.dumps({"source": fingerprint, "identity": identity}) + "\n")
    return app

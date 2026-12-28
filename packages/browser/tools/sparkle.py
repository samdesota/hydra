"""The pinned Sparkle release: its signing tools, and the framework Hydra ships for updates."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import urllib.request

from common import LOCAL, ROOT, run

ACCOUNT = "hydra"
VERSION = "2.11.1"
SHA256 = "d1ab0b72bb04127d1bc3c530a65521a69399149c772d18937e4b5a18a73ade98"
URL = f"https://github.com/sparkle-project/Sparkle/releases/download/{VERSION}/Sparkle-{VERSION}.tar.xz"
FRAMEWORK = "Contents/Frameworks/Sparkle.framework"
# Headers are for building against; the XPC services serve only sandboxed apps.
UNUSED = ("Headers", "PrivateHeaders", "Modules", "XPCServices")


def download():
    """The unpacked release, checked against its pinned hash first."""
    directory = LOCAL / "tools" / f"sparkle-{VERSION}"
    if not (directory / "bin/sign_update").is_file():
        directory.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=directory.parent) as temp:
            archive, unpacked = Path(temp, "sparkle.tar.xz"), Path(temp, "sparkle")
            print("Downloading", URL, flush=True)
            with urllib.request.urlopen(URL, timeout=60) as response, archive.open("wb") as handle:
                shutil.copyfileobj(response, handle)
            if hashlib.sha256(archive.read_bytes()).hexdigest() != SHA256:
                raise RuntimeError("The Sparkle download does not match its pinned SHA-256")
            unpacked.mkdir()
            run(["tar", "-xf", archive, "-C", unpacked], label="release-sparkle")
            shutil.rmtree(directory, ignore_errors=True)
            unpacked.rename(directory)
    return directory


def tool(name="sign_update"):
    return download() / "bin" / name


def public_key():
    """The key installed copies trust. Its private half is only in the releaser's Keychain."""
    return json.loads((ROOT / "config/release.json").read_text())["sparkle_public_key"]


def check_key():
    """A release signed with another key could never be installed as an update."""
    found = subprocess.run([str(tool("generate_keys")), "--account", ACCOUNT, "-p"],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if found.returncode:
        raise RuntimeError(f"No Sparkle key for account {ACCOUNT} in your Keychain; import your backup")
    if found.stdout.strip() != public_key():
        raise RuntimeError("Your Keychain's Sparkle key is not sparkle_public_key in config/release.json")


def embed(app, source=None):
    """Copy the framework into the app, without the parts Hydra never uses."""
    target = app / FRAMEWORK
    shutil.rmtree(target, ignore_errors=True)
    run(["cp", "-cR", source or download() / "Sparkle.framework", target], label="release-sparkle")
    for name in UNUSED:
        for path in [target / name, *target.glob(f"Versions/*/{name}")]:
            if path.is_symlink():
                path.unlink()
            elif path.is_dir():
                shutil.rmtree(path)


def info_plist(repository):
    """Read by Sparkle, and by hydra/updater_mac.mm: without these keys an app never updates."""
    return {"SUFeedURL": f"https://github.com/{repository}/releases/latest/download/appcast.xml",
            "SUPublicEDKey": public_key(),
            # Check without asking first; installing still needs the user's agreement.
            "SUEnableAutomaticChecks": True}


def sign(path):
    account = ["--account", ACCOUNT]
    log = run([tool(), *account, "-p", path], label="release-sparkle").read_text()
    signature = log.split("\n", 1)[1].rsplit("\nHYDRA_EXIT_CODE=", 1)[0].strip()
    if not re.fullmatch(r"[A-Za-z0-9+/]{86}==", signature):
        raise RuntimeError(f"Sparkle did not sign {path.name}: {signature[:200]}")
    run([tool(), *account, "--verify", path, signature], label="release-sparkle")
    return signature

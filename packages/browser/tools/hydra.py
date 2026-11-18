#!/usr/bin/env python3
"""Hydra local Chromium build entry point (Python 3.9+)."""
import argparse
import json
import os
import platform
import shutil
import subprocess
import sys

import patches
import signing
from shared_build_state import build_lock
from upstream import check_update

from common import (CHECKOUT, CHROMIUM_HOME, DEPOT, LOCAL, LOGS, MANIFEST, OUT, ROOT, SRC,
                    ancestor_node_modules, built_app, git_output,
                    require_external_checkout, require_revision, run)


def bootstrap():
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise RuntimeError("The first supported build host is macOS arm64")
    if " " in str(ROOT):
        raise RuntimeError("Chromium requires a checkout path without spaces")
    run(["xcodebuild", "-version"], label="xcode")
    LOCAL.mkdir(exist_ok=True)
    if not DEPOT.exists():
        run(["git", "clone", MANIFEST["depot_tools_repository"], DEPOT],
            label="depot-clone")
    actual = git_output("rev-parse", "HEAD", cwd=DEPOT)
    if actual != MANIFEST["depot_tools_revision"]:
        if git_output("status", "--porcelain", cwd=DEPOT):
            raise RuntimeError("depot_tools has local changes; refusing to switch")
        run(["git", "fetch", "origin", MANIFEST["depot_tools_revision"]],
            cwd=DEPOT, label="depot-fetch")
        run(["git", "checkout", "--detach", MANIFEST["depot_tools_revision"]],
            cwd=DEPOT, label="depot-pin")
    if not CHECKOUT.exists() and not CHECKOUT.is_symlink():
        CHROMIUM_HOME.mkdir(parents=True, exist_ok=True)
        CHECKOUT.symlink_to(CHROMIUM_HOME, target_is_directory=True)
    require_external_checkout()
    config = "solutions = " + repr([{
        "name": "src", "url": MANIFEST["repository"], "managed": False,
        "custom_deps": {}, "custom_vars": {},
    }]) + "\ntarget_os = []\n"
    config_path = CHECKOUT / ".gclient"
    if config_path.exists() and config_path.read_text() != config:
        raise RuntimeError("Existing .gclient differs; refusing to overwrite")
    config_path.write_text(config)
    run([DEPOT / "ensure_bootstrap"], label="depot-bootstrap")
    if not (DEPOT / "python3_bin_reldir.txt").exists():
        raise RuntimeError("depot_tools Python bootstrap did not finish")


def relocate():
    """Move an in-repository checkout to CHROMIUM_HOME and link it back."""
    if CHECKOUT.is_symlink():
        require_external_checkout()
        print("Chromium checkout is already at", CHECKOUT.resolve())
        return
    if not CHECKOUT.is_dir():
        raise RuntimeError("No Chromium checkout to relocate; run bootstrap")
    target = CHROMIUM_HOME
    if target.exists() or target.is_symlink():
        raise RuntimeError(f"{target} already exists; refusing to overwrite it")
    if " " in str(target) or ancestor_node_modules(target):
        raise RuntimeError(f"{target} has a space or an ancestor node_modules; "
                           "set HYDRA_CHROMIUM_DIR to another directory")
    target.parent.mkdir(parents=True, exist_ok=True)
    with build_lock(LOCAL):
        try:
            os.rename(CHECKOUT, target)
        except OSError as error:
            raise RuntimeError(f"Cannot move the checkout to {target} ({error.strerror}); "
                               "choose a directory on the same volume") from error
        CHECKOUT.symlink_to(target, target_is_directory=True)
    print("Moved Chromium checkout to", target)


def sync():
    if not (CHECKOUT / ".gclient").exists():
        raise RuntimeError("Run bootstrap first")
    require_external_checkout()
    if SRC.exists() and (SRC / ".git").exists():
        if (LOCAL / "applied.json").exists():
            raise RuntimeError("Run unapply before syncing upstream")
        if git_output("status", "--porcelain", "--untracked-files=no"):
            raise RuntimeError("Upstream has local edits; unapply Hydra before sync")
    run([DEPOT / "gclient", "sync", "--no-history", "--revision",
         "src@" + MANIFEST["revision"]], cwd=CHECKOUT, label="sync")
    require_revision()


def configure():
    require_external_checkout()
    require_revision()
    OUT.mkdir(parents=True, exist_ok=True)
    desired = (ROOT / "config" / "args.gn").read_text()
    args = OUT / "args.gn"
    if args.exists() and args.read_text() != desired:
        raise RuntimeError("Existing args.gn differs; review it before replacing")
    args.write_text(desired)
    run([DEPOT / "gn", "gen", "out/Hydra"], cwd=SRC, label="gn")


def package_ui():
    run(["node", ROOT / "tools/ui.mjs", "--package"], label="ui-package")


def build(targets):
    with build_lock(LOCAL):
        _build(targets)


def _build(targets):
    require_external_checkout()
    require_revision()
    package_ui()
    patches.refresh_generated([
        "chrome/browser/resources/webui_browser/hydra/shell.ts",
        "chrome/browser/resources/webui_browser/hydra/shell.css",
        "chrome/browser/resources/webui_browser/hydra/agent.ts",
        "chrome/browser/resources/webui_browser/hydra/agent.css",
    ])
    if not all(target.startswith("chrome/browser/resources/") for target in targets):
        # Upstream splits Blink generation for remote workers; each local
        # action also spawns a full CPU-sized Python pool. Running those
        # actions together oversubscribes this Mac. A serial prepass keeps
        # each action's internal parallelism and leaves C++ parallelism intact.
        run([DEPOT / "autoninja", "-C", "out/Hydra", "--fast_local", "-j", "1",
             "third_party/blink/renderer/bindings:generate_bindings_all"],
            cwd=SRC, label="bindings")
    run([DEPOT / "autoninja", "-C", "out/Hydra", "--fast_local", *targets], cwd=SRC,
        label="build")
    if "chrome" in targets:
        run(["node", ROOT.parent / "agents/tools/build.mjs", "--package",
             built_app(OUT)[0] / "Contents/Resources/hydra-agents"], label="agents-package")
        signing.sign_if_configured()


def ui():
    run(["node", ROOT / "tools/ui.mjs"], label="ui")


def launch(extra):
    source, binary = built_app(OUT)
    if not binary.exists():
        raise RuntimeError("No Hydra build; run build first")
    binary = signing.sign_if_configured() / binary.relative_to(source)
    LOGS.mkdir(exist_ok=True)
    development = "--dev" in extra
    extra = [arg for arg in extra if arg != "--dev"]
    if development:
        port = os.environ.get("HYDRA_DEBUG_PORT", "9222")
        if not port.isascii() or not port.isdecimal() or not 1 <= int(port) <= 65535:
            raise RuntimeError("HYDRA_DEBUG_PORT must be an integer from 1 to 65535")
        ui()
        extra = [
            "--hydra-ui-dir=" + str(LOCAL / "ui-dev"),
            "--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2",
            # Port zero marks ordinary browsing as automated (navigator.webdriver).
            # Keep this in sync with devtools-endpoint.mjs for UI reloads.
            "--remote-debugging-port=" + str(int(port)),
            *extra,
        ]
    run(["node", ROOT.parent / "agents/tools/build.mjs"], label="agents-runtime")
    extra = ["--hydra-agent-runtime=" + str(LOCAL / "agents-worker"), *extra]
    run([binary, "--user-data-dir=" + str(LOCAL / "profile"),
         "--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl",
         "--enable-logging", "--log-file=" + str(LOGS / "chromium-runtime.log"),
         "--no-first-run", "--restore-last-session", *extra], label="browser")


def doctor():
    print(json.dumps({
        "host": platform.platform(), "architecture": platform.machine(),
        "free_gib": round(shutil.disk_usage(ROOT).free / 1024**3, 1),
        "upstream_revision": MANIFEST["revision"],
        "source_exists": SRC.exists(), "depot_exists": DEPOT.exists(),
        "output": str(OUT), "logs": str(LOGS),
    }, indent=2))
    run(["xcodebuild", "-version"], label="doctor")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["doctor", "bootstrap", "sync",
                                           "apply", "unapply", "check-update", "relocate",
                                           "configure", "build", "ui", "run", "signing", "sign"])
    parser.add_argument("args", nargs=argparse.REMAINDER)
    options = parser.parse_args()
    if options.command == "build":
        build(options.args or ["chrome"])
    elif options.command == "run":
        launch(options.args)
    elif options.command == "signing":
        if len(options.args) != 1:
            parser.error("signing requires a certificate SHA-1 fingerprint")
        signing.configure_identity(options.args[0])
    elif options.command == "sign":
        signing.sign_if_configured()
    elif options.command in ("apply", "unapply"):
        require_revision()
        if options.command == "apply":
            package_ui()
        with build_lock(LOCAL):
            getattr(patches, options.command)()
    elif options.command == "check-update":
        if len(options.args) != 1:
            parser.error("check-update requires a full Chromium commit SHA")
        check_update(options.args[0])
    else:
        globals()[options.command]()


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, subprocess.CalledProcessError) as error:
        print("Hydra:", error, file=sys.stderr)
        sys.exit(1)

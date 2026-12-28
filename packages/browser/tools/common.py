"""Shared paths and durable command logging for Hydra's local build."""
import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import time

from stage_timing import stage

ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = ROOT.parents[1]
LOCAL = REPO_ROOT / ".local"
# .local/chromium links to a checkout outside the repository. Chromium's
# TypeScript build resolves packages through every ancestor node_modules, so a
# checkout inside the repository would compile against Hydra's npm packages.
CHECKOUT = LOCAL / "chromium"
CHROMIUM_HOME = Path(os.environ.get("HYDRA_CHROMIUM_DIR") or Path.home() / ".hydra" / "chromium")
SRC = CHECKOUT / "src"
DEPOT = LOCAL / "depot_tools"
OUT = SRC / "out" / "Hydra"
# Distribution builds never share outputs with the development build.
RELEASE_OUT = SRC / "out" / "Release"
# Product branding (patch 0031) names the bundle and its executable. Sources
# without that patch still build Chromium.app, so tools accept either name.
APP_BUNDLE = "Hydra.app"
APP_EXECUTABLE = "Contents/MacOS/Hydra"
LEGACY_APP_BUNDLE = "Chromium.app"
LEGACY_APP_EXECUTABLE = "Contents/MacOS/Chromium"
APP_LAYOUTS = ((APP_BUNDLE, APP_EXECUTABLE), (LEGACY_APP_BUNDLE, LEGACY_APP_EXECUTABLE))
LOGS = REPO_ROOT / ".logs"
MANIFEST = json.loads((ROOT / "upstream.json").read_text())


def environment():
    env = os.environ.copy()
    env["PATH"] = str(DEPOT) + os.pathsep + env["PATH"]
    env["DEPOT_TOOLS_UPDATE"] = "0"
    env["PYTHONUNBUFFERED"] = "1"
    return env


def run(command, *, cwd=ROOT, label="command", env=None):
    """Stream subprocess output to the console and a timestamped log."""
    with stage('command.' + label):
        return _run(command, cwd=cwd, label=label, env=env)


def _run(command, *, cwd, label, env):
    LOGS.mkdir(exist_ok=True)
    timestamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    path = LOGS / (timestamp + "-" + label + ".log")
    command = [str(arg) for arg in command]
    print("Log:", path, flush=True)
    started = time.monotonic()
    with path.open("w") as log:
        log.write(json.dumps({"command": command, "cwd": str(cwd)}) + "\n")
        log.flush()
        process = subprocess.Popen(command, cwd=cwd, env=env or environment(),
                                   stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, text=True,
                                   errors="replace", bufsize=1)
        try:
            for line in process.stdout:
                log.write(line)
                log.flush()
                print(line, end="", flush=True)
            code = process.wait()
        except KeyboardInterrupt:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
            raise
        log.write("\nHYDRA_EXIT_CODE=" + str(code) + "\n")
        elapsed = round(time.monotonic() - started, 3)
        log.write("HYDRA_ELAPSED_SECONDS=" + str(elapsed) + "\n")
    with (LOGS / "commands.jsonl").open("a") as metrics:
        metrics.write(json.dumps({"label": label, "command": command,
                                  "elapsed_seconds": elapsed, "exit_code": code,
                                  "log": str(path)}) + "\n")
    if code:
        raise RuntimeError(f"{label} failed ({code}); see {path}")
    return path


def git_output(*args, cwd=SRC):
    return subprocess.check_output(["git", *args], cwd=cwd, text=True).strip()


def ancestor_node_modules(path):
    return [parent / "node_modules" for parent in Path(path).parents
            if (parent / "node_modules").is_dir()]


def require_external_checkout():
    if not CHECKOUT.is_symlink():
        raise RuntimeError("Chromium is checked out inside the repository; "
                           "run `python3 tools/hydra.py relocate` first")
    leaks = ancestor_node_modules(CHECKOUT.resolve())
    if leaks:
        raise RuntimeError(f"Chromium checkout {CHECKOUT.resolve()} is below {leaks[0]}; "
                           "its TypeScript build would resolve those packages")


def require_revision():
    actual = git_output("rev-parse", "HEAD")
    if actual != MANIFEST["revision"]:
        raise RuntimeError(f"Upstream is {actual}, expected {MANIFEST['revision']}")


def built_app(out):
    """Return (bundle, executable) for the app most recently built in out.

    The shared output can hold both names after switching branches, so the
    newest executable wins. Defaults to the Hydra name when neither exists."""
    found = [(out / bundle, out / bundle / executable) for bundle, executable in APP_LAYOUTS
             if (out / bundle / executable).is_file()]
    if not found:
        return out / APP_BUNDLE, out / APP_BUNDLE / APP_EXECUTABLE
    return max(found, key=lambda app: app[1].stat().st_mtime_ns)

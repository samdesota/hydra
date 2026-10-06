"""Check a candidate upstream revision without changing the build checkout."""
import json
import re
import subprocess
import tempfile
from pathlib import Path

from common import LOGS, MANIFEST, ROOT, SRC, run
import patches


def check_update(revision):
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise RuntimeError("Use a full 40-character upstream commit SHA")
    exists = subprocess.run(["git", "cat-file", "-e", revision + "^{commit}"],
                            cwd=SRC, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL)
    if exists.returncode:
        run(["git", "fetch", "--depth=1", "origin", revision], cwd=SRC,
            label="upstream-fetch")
    series = patches.series(ROOT)
    touched = patches.touched_paths(series)
    report = {"current": MANIFEST["revision"], "candidate": revision,
              "patch_count": len(series), "patches_apply": False,
              "build_tested": False}
    try:
        with tempfile.TemporaryDirectory(prefix="hydra-upstream-check-") as temp:
            stage = Path(temp)
            for name in touched:
                contents = subprocess.check_output(
                    ["git", "show", f"{revision}:{name}"], cwd=SRC)
                target = stage / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(contents)
            for file in (ROOT / "overlay").rglob("*"):
                if not file.is_file():
                    continue
                name = file.relative_to(ROOT / "overlay")
                exists = subprocess.run(
                    ["git", "cat-file", "-e", f"{revision}:{name}"], cwd=SRC,
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                if exists.returncode == 0:
                    raise RuntimeError(f"Upstream now owns Hydra overlay path: {name}")
            patches.check(stage, series)
            report["patches_apply"] = True
    except Exception as error:
        report["error"] = str(error)
        raise
    finally:
        LOGS.mkdir(exist_ok=True)
        path = LOGS / f"upstream-check-{revision}.json"
        path.write_text(json.dumps(report, indent=2) + "\n")
        print("Upstream compatibility report:", path)
    print("Patches apply. Build and smoke-test the candidate before promoting it.")

"""Apply a small patch series and owned files without resetting user changes."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

from common import LOCAL, REPO_ROOT, ROOT, SRC


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def series(root):
    names = [line.strip() for line in (root / "patches/series").read_text().splitlines()
             if line.strip() and not line.lstrip().startswith("#")]
    return [root / "patches" / name for name in names]


def apply(root=ROOT, src=SRC, state=LOCAL / "applied.json"):
    patches = series(root)
    owned = {str(p.relative_to(root / "overlay")): p
             for p in (root / "overlay").rglob("*") if p.is_file()}
    expected = {name: digest(path) for name, path in owned.items()}
    patch_hashes = {p.name: digest(p) for p in patches}
    if state.exists():
        recorded = json.loads(state.read_text())
        if recorded["files"] != expected or recorded["patches"] != patch_hashes:
            raise RuntimeError("Hydra sources changed; unapply before applying again")
        verify_files(src, recorded)
        check(src, patches, reverse=True)
        print("Hydra patches already applied")
        return
    for name in owned:
        if (src / name).exists():
            raise RuntimeError(f"Refusing to overwrite existing file: {name}")
    check(src, patches)
    invoke(src, patches)
    try:
        for name, path in owned.items():
            target = src / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, target)
        state.parent.mkdir(parents=True, exist_ok=True)
        state.write_text(json.dumps({"files": expected, "patches": patch_hashes}, indent=2) + "\n")
    except Exception:
        for name, sha in expected.items():
            target = src / name
            if target.is_file() and digest(target) == sha:
                target.unlink()
        invoke(src, patches, reverse=True)
        raise
    print(f"Applied {len(patches)} patches and {len(owned)} Hydra files")


def refresh_generated(names, root=ROOT, src=SRC, state=LOCAL / "applied.json"):
    """Refresh build outputs only after checking the applied checkout is unmodified."""
    if not state.exists():
        raise RuntimeError("Run apply before building Chromium")
    recorded = json.loads(state.read_text())
    verify_files(src, recorded)
    expected = {str(p.relative_to(root / "overlay")): digest(p)
                for p in (root / "overlay").rglob("*") if p.is_file()}
    if (recorded["patches"] != {p.name: digest(p) for p in series(root)}
            or set(expected) != set(recorded["files"])
            or any(expected[name] != sha for name, sha in recorded["files"].items()
                   if name not in names)):
        raise RuntimeError("Hydra sources changed; unapply and apply before building")
    for name in names:
        if name not in expected:
            raise RuntimeError(f"Generated resource missing: {name}")
    originals = {name: (src / name).read_bytes() for name in names}
    try:
        for name in names:
            if expected[name] != recorded["files"][name]:
                shutil.copyfile(root / "overlay" / name, src / name)
        updated = {**recorded, "files": expected}
        temporary = state.with_suffix(".tmp")
        temporary.write_text(json.dumps(updated, indent=2) + "\n")
        temporary.replace(state)
    except Exception:
        for name, content in originals.items():
            (src / name).write_bytes(content)
        raise


def verify_files(src, recorded):
    for name, sha in recorded["files"].items():
        target = src / name
        if not target.is_file() or digest(target) != sha:
            raise RuntimeError(f"Hydra checkout file changed: {name}; preserve edits before unapplying")


def unapply(root=ROOT, src=SRC, state=LOCAL / "applied.json"):
    if not state.exists():
        raise RuntimeError("No applied patch record; refusing to guess what to remove")
    recorded = json.loads(state.read_text())
    patches = series(root)
    if recorded["patches"] != {p.name: digest(p) for p in patches}:
        raise RuntimeError("Patch definitions changed; restore applied versions before unapplying")
    verify_files(src, recorded)
    check(src, patches, reverse=True)
    invoke(src, patches, reverse=True)
    for name in recorded["files"]:
        (src / name).unlink()
    state.unlink()
    print("Removed Hydra patches; unrelated checkout changes preserved")


def apply_one(src, patch, reverse):
    args = ["git", "apply", *( ["--reverse"] if reverse else []), str(patch)]
    subprocess.run(args, cwd=src, check=True)


def invoke(src, patches, *, reverse=False):
    completed = []
    try:
        for patch in reversed(patches) if reverse else patches:
            apply_one(src, patch, reverse)
            completed.append(patch)
    except Exception:
        for patch in reversed(completed):
            apply_one(src, patch, not reverse)
        raise


def touched_paths(patches):
    touched = set()
    for patch in patches:
        # Git filters paths when invoked from a repository subdirectory.
        # Read every patch path regardless of the caller's working directory.
        stats = subprocess.check_output(["git", "apply", "--numstat", str(patch)],
                                        cwd=REPO_ROOT, text=True)
        for line in stats.splitlines():
            name = line.split("\t", 2)[2]
            path = Path(name)
            if path.is_absolute() or ".." in path.parts or name.startswith('"'):
                raise RuntimeError(f"Unsupported patch path: {name}")
            touched.add(path)
    return touched


def check(src, patches, *, reverse=False):
    # git apply --check with several files does not simulate earlier patches.
    # Preflight the ordered series on copies of only the touched files.
    touched = touched_paths(patches)
    with tempfile.TemporaryDirectory(prefix="hydra-patch-check-") as temp:
        stage = Path(temp)
        for name in touched:
            original = src / name
            if original.is_symlink():
                raise RuntimeError(f"Refusing to patch a symlink: {name}")
            if original.exists():
                target = stage / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(original, target)
        invoke(stage, patches, reverse=reverse)

"""Copy-on-write snapshots of completed native builds; never share writable files."""
from stage_timing import measured
import ctypes
import json
import os
from pathlib import Path
import shutil
import sys

import subprocess


def clone_tree(source, destination, source_root=None, destination_root=None):
    """Clone regular files on APFS, preserving timestamps needed by the build cache."""
    if sys.platform != 'darwin':
        raise RuntimeError('Isolated native builds currently require macOS copy-on-write cloning.')
    source_root = source_root or source
    destination_root = destination_root or destination
    clone = ctypes.CDLL(None, use_errno=True).clonefile
    clone.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
    clone.restype = ctypes.c_int
    count = 0
    def copy(src, dst):
        nonlocal count
        if src.is_symlink():
            target = os.readlink(src)
            # Internal absolute symlinks must resolve into the snapshot, not its donor.
            if os.path.isabs(target) and Path(target).resolve().is_relative_to(source_root.resolve()):
                target = str(destination_root / Path(target).resolve().relative_to(source_root.resolve()))
            dst.symlink_to(target)
        elif src.is_dir():
            dst.mkdir()
            for child in src.iterdir():
                copy(child, dst / child.name)
            shutil.copystat(src, dst)
        else:
            if clone(os.fsencode(src), os.fsencode(dst), 0):
                error = ctypes.get_errno()
                raise OSError(error, f'Cannot clone {src}; use an APFS volume with available space')
            shutil.copystat(src, dst)
            count += 1
            if count % 50000 == 0:
                print(f'Cloned {count:,} native files…', flush=True)
    copy(source, destination)


def runtime_identity(build):
    root = build / '.local/chromium/src/out/Hydra'
    return {str(p.relative_to(root)): (['link', os.readlink(p)] if p.is_symlink()
            else [p.stat().st_size, p.stat().st_mtime_ns])
            for p in sorted(root.rglob('*')) if p.is_symlink() or p.is_file()}


@measured("runtime.validate-snapshot")
def valid_snapshot(build):
    try:
        expected = json.loads((build / '.local/snapshot.json').read_text())['files']
        return bool(expected) and expected == runtime_identity(build)
    except (OSError, ValueError, KeyError):
        return False


@measured("runtime.snapshot")
def snapshot(repository, destination):
    """Caller holds the shared build lock until copying completes. Never copy objects/source."""
    repository, destination = repository.resolve(), destination.resolve()
    src = repository / '.local/chromium/src'
    out = src / 'out/Hydra'
    target = destination / '.local/chromium/src/out/Hydra'
    names = subprocess.check_output([str(src / 'buildtools/mac/gn'), 'desc', 'out/Hydra',
                                     '//chrome:chrome', 'runtime_deps'], cwd=src, text=True).splitlines()
    target.mkdir(parents=True)
    def copy(relative):
        original, copied = out / relative, target / relative
        if copied.exists() or copied.is_symlink():
            return
        if not original.is_relative_to(out) or '..' in relative.parts:
            raise RuntimeError(f'Runtime dependency escapes the build output: {relative}')
        copied.parent.mkdir(parents=True, exist_ok=True)
        clone_tree(original, copied, out, target)
    # Parent bundles first; GN may also enumerate their individual contents.
    for name in sorted(set(names), key=lambda n: (len(Path(n).parts), n)):
        copy(Path(name))
    # Follow every bundle/resource symlink and copy its target as well. No live shared links.
    checked = set()
    while True:
        links = [p for p in target.rglob('*') if p.is_symlink() and p not in checked]
        if not links:
            break
        for link in links:
            checked.add(link)
            resolved = link.resolve()
            if not resolved.is_relative_to(target):
                raise RuntimeError(f'Runtime symlink escapes the snapshot: {link}')
            copy(resolved.relative_to(target))
    print(f'Runtime snapshot contains {len(runtime_identity(destination)):,} files/links.', flush=True)

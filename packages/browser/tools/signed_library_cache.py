"""Reuse signed component dylibs by input bytes and signer, without shared writable files."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import tempfile

from shared_build_state import atomic_json, build_lock
from task_build_clone import clone_tree

VERSION = 1


def attributes(path):
    # Apple's bundled Python lacks os.listxattr/getxattr. Use Darwin's native API.
    libc = ctypes.CDLL(None, use_errno=True)
    libc.listxattr.argtypes = [ctypes.c_char_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int]
    libc.listxattr.restype = ctypes.c_ssize_t
    libc.getxattr.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_void_p,
                             ctypes.c_size_t, ctypes.c_uint32, ctypes.c_int]
    libc.getxattr.restype = ctypes.c_ssize_t
    def read(function, prefix, suffix):
        size = function(*prefix, None, 0, *suffix)
        if size < 0:
            raise OSError(ctypes.get_errno(), f'Cannot read extended attributes: {path}')
        buffer = ctypes.create_string_buffer(size)
        count = function(*prefix, buffer, size, *suffix)
        if count < 0:
            raise OSError(ctypes.get_errno(), f'Extended attributes changed: {path}')
        return buffer.raw[:count]
    names = read(libc.listxattr, [os.fsencode(path)], [0]).split(b'\0')
    return {os.fsdecode(name): read(libc.getxattr, [os.fsencode(path), name], [0, 0]).hex()
            for name in sorted(names) if name}


def fingerprint(path):
    """Include modes and extended attributes so cloning never drops new source metadata."""
    value = hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            value.update(chunk)
    return {'sha256': value.hexdigest(), 'mode': stat.S_IMODE(path.stat().st_mode), 'xattrs': attributes(path)}


def cached_library(repository, target, signer, sign):
    """Return True on reuse; otherwise sign the private target and publish a cache copy."""
    if target.is_symlink() or not target.is_file():
        raise RuntimeError(f'Refusing to cache a non-regular component library: {target}')
    inputs = {'version': VERSION, 'name': target.name, 'signer': signer, 'source': fingerprint(target)}
    key = hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()
    root = repository / '.local/signed-library-cache'
    entry = root / 'entries' / key
    with build_lock(root / 'locks' / key):
        artifact = entry / target.name
        try:
            receipt = json.loads((entry / 'receipt.json').read_text())
            valid = (not artifact.is_symlink() and artifact.is_file() and
                     receipt['inputs'] == inputs and receipt['signed'] == fingerprint(artifact))
        except (OSError, ValueError, KeyError):
            valid = False
        if valid:
            # clonefile creates an independent inode; later signing/builds cannot mutate the cache.
            with tempfile.TemporaryDirectory(prefix='.signed-', dir=target.parent) as temporary:
                copied = Path(temporary) / target.name
                clone_tree(artifact, copied)
                copied.replace(target)
            return True
        # Cache files are never launched or linked into runtimes. A damaged entry can be rebuilt.
        if entry.exists():
            shutil.rmtree(entry)
        sign()
        entry.parent.mkdir(parents=True, exist_ok=True)
        staging = Path(tempfile.mkdtemp(prefix='.pending-', dir=entry.parent))
        try:
            clone_tree(target, staging / target.name)
            atomic_json(staging / 'receipt.json', {'inputs': inputs, 'signed': fingerprint(staging / target.name)})
            staging.rename(entry)
        finally:
            if staging.exists():
                shutil.rmtree(staging)
        return False

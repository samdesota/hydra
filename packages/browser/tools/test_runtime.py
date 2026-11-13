"""Resolve a test/automation browser binary from an immutable snapshot of the shared build.

Test browsers never run from the shared out/Hydra output, so they never block a
shared rebuild (see running_browser in shared_build.py). Snapshots are keyed by
the current outputs, reused while unchanged, and old unused ones are removed.
Prints the executable path on stdout; progress goes to stderr.
"""
import argparse
import contextlib
import fcntl
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time

from common import built_app
from shared_build_state import atomic_json
from task_build_clone import runtime_identity, snapshot, valid_snapshot

VERSION = 1
KEEP = 2  # Newest unused snapshots kept besides the current one.
GRACE = 600  # Seconds a resolved snapshot stays protected before its browser starts.
OUT = Path('.local/chromium/src/out/Hydra')
WARM_TIMEOUT = 300


def repository_of(worktree):
    """The main checkout that owns the shared build, also when called from a worktree."""
    try:
        common = subprocess.check_output(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'],
                                         cwd=worktree, text=True, stderr=subprocess.DEVNULL).strip()
        return Path(common).parent.resolve()
    except (OSError, subprocess.CalledProcessError):
        return Path(worktree).resolve()


def output_key(repository):
    """Cheap fingerprint of the runtime-relevant shared outputs (no recursive scan of obj/)."""
    out = repository / OUT
    bundle = built_app(out)[0]
    files = [p for p in out.iterdir() if p.is_file() and not p.is_symlink()]
    files += [p for p in bundle.rglob('*') if p.is_file() or p.is_symlink()]
    entries = sorted([str(p.relative_to(out)), p.lstat().st_size, p.lstat().st_mtime_ns] for p in files)
    data = json.dumps({'version': VERSION, 'files': entries}).encode()
    return hashlib.sha256(data).hexdigest()[:20]


def processes():
    return subprocess.check_output(['ps', '-axo', 'command='], text=True).splitlines()


def in_use(directory, lines):
    prefix = str(directory) + '/'
    return any(line.strip().startswith(prefix) for line in lines)


def last_used(directory):
    for path in (directory / '.local/last-used', directory):
        with contextlib.suppress(OSError):
            return path.stat().st_mtime
    return 0


def cleanup(root, current, lines=None, now=None):
    """Remove stale snapshots that no process runs from. Caller holds the runtime lock."""
    now = time.time() if now is None else now
    lines = processes() if lines is None else lines
    candidates = [d for d in root.iterdir() if d.is_dir() and d.name != current and not d.name.startswith('.')]
    candidates.sort(key=last_used, reverse=True)
    for index, directory in enumerate(candidates):
        complete = (directory / '.local/snapshot.json').exists()
        if complete and (index < KEEP or now - last_used(directory) < GRACE):
            continue
        if not complete and now - last_used(directory) < GRACE:
            continue  # Possibly still being copied by an interrupted predecessor; retry later.
        if in_use(directory, lines):
            continue
        shutil.rmtree(directory, ignore_errors=True)


@contextlib.contextmanager
def lock(path, blocking):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('a') as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
        except BlockingIOError:
            yield False
            return
        try:
            yield True
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def mark_used(directory):
    (directory / '.local/last-used').touch()


def newest_valid(root):
    snapshots = [d for d in root.iterdir() if d.is_dir() and (d / '.local/snapshot.json').exists()] if root.is_dir() else []
    for directory in sorted(snapshots, key=last_used, reverse=True):
        if valid_snapshot(directory):
            return directory
    return None


def resolve(repository, relative=None, log=sys.stderr):
    """Return the snapshot path of `relative` (default: the built app executable) under out/Hydra."""
    repository = repository.resolve()
    out = repository / OUT
    relative = Path(relative) if relative else built_app(out)[1].relative_to(out)
    if not (out / relative).is_file():
        raise FileNotFoundError(f'No shared Hydra build at {out / relative}')
    root = repository / '.local/test-runtimes'
    with lock(root / '.lock', blocking=True):
        key = output_key(repository)
        directory = root / key
        if not valid_snapshot(directory):
            directory = None
            # Copying must not race a rebuild; never wait behind a long build.
            with lock(repository / '.local/shared-build/lock', blocking=False) as acquired:
                if acquired:
                    directory = root / output_key(repository)
                    # Incomplete or damaged copies are never used by a browser: snapshot.json is written last.
                    if in_use(directory, processes()):
                        raise RuntimeError(f'Test runtime {directory} was modified while a browser uses it; close it and retry.')
                    shutil.rmtree(directory, ignore_errors=True)
                    print('Snapshotting the shared native build for test browsers…', file=log, flush=True)
                    started = time.monotonic()
                    with contextlib.redirect_stdout(log):
                        snapshot(repository, directory)
                    atomic_json(directory / '.local/snapshot.json', {'files': runtime_identity(directory)})
                    print(f'Test runtime ready in {time.monotonic() - started:.1f}s: {directory}', file=log, flush=True)
            if directory is None:
                directory = newest_valid(root)
                if directory is None:
                    raise RuntimeError('A shared native build is running and no test runtime snapshot exists yet. '
                                       'Wait for the build to finish, or set HYDRA_TEST_BINARY.')
                print('A shared build is running; using the previous test runtime snapshot.', file=log, flush=True)
        binary = directory / OUT / relative
        if not binary.is_file():
            raise FileNotFoundError(f'Test runtime snapshot lacks {relative}')
        # Outside the shared build lock: a rebuild may proceed while macOS validates the copy.
        warm(directory, binary, log)
        mark_used(directory)
        cleanup(root, directory.name)
    return binary


def warm(directory, binary, log):
    """Load every library once so callers' startup timeouts don't absorb first-load validation."""
    marker = directory / '.local/warmed'
    if marker.exists():
        return
    print('Validating the new test runtime with macOS (first load of new libraries; about a minute)…',
          file=log, flush=True)
    started = time.monotonic()
    try:
        subprocess.run([str(binary), '--version'], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=WARM_TIMEOUT, check=True)
    except (OSError, subprocess.SubprocessError) as error:
        print(f'Test runtime warm-up failed ({error}); the first launch may be slow.', file=log, flush=True)
        return
    marker.touch()
    print(f'Test runtime validated in {time.monotonic() - started:.0f}s.', file=log, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--worktree', type=Path, default=Path.cwd())
    parser.add_argument('--binary', help='Executable inside the shared out/Hydra to map into the snapshot.')
    options = parser.parse_args()
    repository = repository_of(options.worktree)
    relative = None
    if options.binary:
        try:
            relative = Path(options.binary).resolve().relative_to((repository / OUT).resolve())
        except ValueError:
            print(options.binary)  # Not the shared output (e.g. a task runtime): use it as given.
            return 0
    try:
        print(resolve(repository, relative))
    except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as error:
        print('Hydra:', error, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())

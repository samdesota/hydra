"""Remove Run app builds for cleaned-up Factory tasks and prune unused native runtimes.

Factory runs this as its `cleanup` hook and passes {"worktrees": [...]} on stdin: the
task checkouts it has removed. Their per-task pointers under .local/task-builds/ are
deleted. Shared runtimes under .local/task-runtimes/builds/ are deleted only when no
pointer references them, no running process uses them, and they are not among the
newest KEEP runtimes. Anything locked by an in-progress build is skipped until next time.
"""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys

from shared_build_state import try_build_lock
from task_build import task_key

KEEP = 4


def processes():
    return subprocess.check_output(['ps', '-axo', 'command='], text=True).splitlines()


def referenced(repository):
    builds = set()
    for pointer in (repository / '.local/task-builds').glob('*/current.json'):
        try:
            builds.add(str(Path(json.loads(pointer.read_text())['build']).resolve()))
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return builds


def created(build):
    receipt = build / '.local/snapshot.json'
    return (receipt if receipt.exists() else build).stat().st_mtime


def remove_pointers(repository, worktrees):
    removed = []
    for worktree in worktrees:
        directory = repository / '.local/task-builds' / task_key(Path(worktree))
        if not directory.is_dir():
            continue
        with try_build_lock(directory / '.local') as locked:
            if locked:
                shutil.rmtree(directory)
                removed.append(directory)
    return removed


def prune_runtimes(repository, keep=KEEP, running=processes):
    root = repository / '.local/task-runtimes/builds'
    if not root.is_dir():
        return []
    builds = sorted((path for path in root.iterdir() if path.is_dir()), key=created, reverse=True)
    commands = running()
    removed = []
    for build in builds[keep:]:
        with try_build_lock(root.parent / 'locks' / build.name) as locked:
            # Re-check under the generation lock: task_build writes pointers while holding it.
            if not locked or str(build.resolve()) in referenced(repository):
                continue
            if any(str(build) + '/' in line for line in commands):
                continue
            shutil.rmtree(build)
            removed.append(build)
    return removed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repository', type=Path, required=True)
    parser.add_argument('--keep', type=int, default=KEEP)
    args = parser.parse_args()
    repository = args.repository.resolve()
    raw = sys.stdin.read().strip()
    worktrees = json.loads(raw).get('worktrees', []) if raw else []
    for path in remove_pointers(repository, worktrees):
        print('Removed task build pointer:', path, flush=True)
    for path in prune_runtimes(repository, args.keep):
        print('Removed unused native runtime:', path, flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())

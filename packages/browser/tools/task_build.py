"""Build serially in the shared workspace and launch immutable task runtimes."""
import argparse
import hashlib
import json
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys

from common import built_app
from shared_build import execute, prepare
from shared_build_state import atomic_json, build_lock, source_identity
from task_build_clone import runtime_identity, snapshot, valid_snapshot
from task_build_sign import identity as signing_identity, sign

VERSION = 3


def task_key(worktree):
    return hashlib.sha256(str(worktree.resolve()).encode()).hexdigest()[:16]


def location(repository, worktree):
    task = task_key(worktree)
    inputs = {'version': VERSION, 'source': source_identity(worktree / 'packages/browser'),
              'signer': signing_identity(repository)}
    generation = hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()[:20]
    directory = repository / '.local/task-builds' / task
    return directory, repository / '.local/task-runtimes/builds' / generation


def binary(build):
    return built_app(build / '.local/chromium/src/out/Hydra')[1]


def processes():
    return subprocess.check_output(['ps', '-axo', 'command='], text=True).splitlines()


def prepare_task(repository, worktree, *, preview=False, allow_large=False, on_ready=lambda path: None):
    directory, build = location(repository, worktree)
    # Serialize the task's pointer updates and requests sharing one native generation.
    # A different generation can sign while the shared builder prepares the next one.
    with build_lock(directory / '.local'), build_lock(build.parent.parent / 'locks' / build.name):
        if valid_snapshot(build):
            print('Native runtime is up to date; reusing the immutable runtime shared by matching tasks.', flush=True)
            if not preview:
                if location(repository, worktree)[1] != build:
                    raise RuntimeError('Task native inputs changed during preparation; Run app again.')
                atomic_json(directory / 'current.json', {'build': str(build)})
                return on_ready(binary(build))
            return
        retry = shlex.join([sys.executable, str(Path(__file__).resolve()), '--repository', str(repository),
                            '--worktree', str(worktree), '--allow-large-build'])
        ready = False
        def publish():
            nonlocal ready
            if preview:
                return
            if location(repository, worktree)[1] != build:
                raise RuntimeError('Task native inputs changed during preparation; Run app again.')
            if build.exists():
                # Completed snapshots are immutable, even if damaged externally.
                if (build / '.local/snapshot.json').exists():
                    raise RuntimeError('Task runtime snapshot was modified; close all apps using that runtime and remove it before retrying.')
                shutil.rmtree(build)
            print('Copying app runtime dependencies into:', build, flush=True)
            snapshot(repository, build)
            ready = True
        # on_ready executes inside the shared lock: no branch can rebuild while we copy.
        # Keep the legacy running-browser guard: old apps may still load shared libraries.
        prepare(repository, worktree, preview=preview, allow_large=allow_large,
                retry_command=retry, on_ready=publish)
        # Signing touches only the copied runtime; the next branch can build meanwhile.
        if ready:
            sign(repository, build, execute)
            if location(repository, worktree)[1] != build:
                raise RuntimeError('Task native inputs changed while publishing; Run app again.')
            atomic_json(build / '.local/snapshot.json', {'files': runtime_identity(build)})
            atomic_json(directory / 'current.json', {'build': str(build)})
            return on_ready(binary(build))


def launch_command(worktree, executable):
    profile = worktree / '.local/factory-app-profile'
    options = [str(executable), f'--user-data-dir={profile}',
               '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
               f'--hydra-ui-dir={worktree}/.local/ui-dev',
               '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
               '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check']
    runtime = worktree / '.local/agents-worker'
    if runtime.is_dir():
        options.append(f'--hydra-agent-runtime={runtime}')
    return options


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repository', type=Path, required=True)
    parser.add_argument('--worktree', type=Path, required=True)
    parser.add_argument('--estimate', action='store_true')
    parser.add_argument('--allow-large-build', action='store_true')
    parser.add_argument('--launch', action='store_true')
    args = parser.parse_args()
    repository, worktree = args.repository.resolve(), args.worktree.resolve()
    child = None
    def cancel(_signum, _frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, cancel)
    def launch(executable):
        nonlocal child
        if args.estimate or not args.launch:
            return
        profile = worktree / '.local/factory-app-profile'
        if any(f'--user-data-dir={profile}' in line for line in processes()):
            raise RuntimeError('This task’s app is already running. Close its window and Run app again to use the prepared build. Other task apps can stay open.')
        profile.mkdir(parents=True, exist_ok=True)
        options = launch_command(worktree, executable)
        print('Launching task profile from the immutable native runtime (new native versions may need macOS validation)…', flush=True)
        # Chromium's crashpad handlers daemonize and outlive the browser; if they inherited our
        # stdout/stderr, Factory would keep seeing the action as running after the app quits.
        log = worktree / '.local/factory-app.log'
        print('Browser output:', log, flush=True)
        with log.open('w') as output:
            child = subprocess.Popen(options, cwd=worktree, stdin=subprocess.DEVNULL,
                                     stdout=output, stderr=subprocess.STDOUT)
    try:
        prepare_task(repository, worktree, preview=args.estimate, allow_large=args.allow_large_build, on_ready=launch)
        return child.wait() if child else 0
    except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as error:
        print('Hydra:', error, file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130
    finally:
        if child and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


if __name__ == '__main__':
    sys.exit(main())

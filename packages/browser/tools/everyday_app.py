"""Install and launch a stable everyday Hydra runtime independent of build output."""
import argparse
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import uuid

from shared_build import execute, prepare
from shared_build_state import atomic_json, build_lock, source_identity
from task_build import binary
from task_build_clone import clone_tree, snapshot
from task_build_sign import sign

REPOSITORY = Path(__file__).resolve().parents[3]


def installed(repository):
    directory = repository / '.local/everyday'
    pointer = directory / 'current.json'
    if not pointer.exists():
        return None
    name = json.loads(pointer.read_text())['generation']
    if not isinstance(name, str) or Path(name).name != name or name in ('.', '..'):
        raise RuntimeError('Invalid everyday app installation pointer.')
    build = directory / 'builds' / name
    if not (build / 'ready.json').is_file() or not binary(build).is_file():
        raise RuntimeError('Everyday app installation is incomplete. Run npm run browser:update.')
    for name in ('ui/shell.js', 'ui/shell.css', 'ui/api.js', 'ui/layout.js',
                 'agents/worker.mjs', 'agents/node'):
        if not (build / name).is_file():
            raise RuntimeError(f'Everyday app is missing {name}. Run npm run browser:update.')
    return build


def require_owned_links(root):
    for path in root.rglob('*'):
        if path.is_symlink() and not path.resolve().is_relative_to(root.resolve()):
            raise RuntimeError(f'Everyday runtime contains an external symlink: {path}')


def install(repository, allow_large=False):
    directory = repository / '.local/everyday'
    with build_lock(directory):
        build = directory / 'builds' / uuid.uuid4().hex
        build.parent.mkdir(parents=True, exist_ok=True)
        identity = source_identity(repository / 'packages/browser')
        try:
            # Copy while the shared build lock is held; signing and packaging use only our copy.
            prepare(repository, repository, allow_large=allow_large,
                    retry_command='npm run browser:update -- --allow-large-build',
                    on_ready=lambda: snapshot(repository, build))
            execute(['node', repository / 'packages/browser/tools/ui.mjs'], repository,
                    build / '.logs/ui.log')
            clone_tree(repository / '.local/ui-dev', build / 'ui')
            for name in ('shell.js', 'shell.css', 'api.js', 'layout.js'):
                if (build / 'ui' / name).stat().st_size > 16 * 1024 * 1024:
                    raise RuntimeError(f'Everyday UI resource exceeds the native loader limit: {name}')
            execute(['node', repository / 'packages/agents/tools/build.mjs', '--package', build / 'agents'],
                    repository, build / '.logs/agents.log')
            require_owned_links(build)
            sign(repository, build, execute)
            if source_identity(repository / 'packages/browser') != identity:
                raise RuntimeError('Native inputs changed during installation; run browser:update again.')
            atomic_json(build / 'ready.json', {'nativeSource': identity})
            atomic_json(directory / 'current.json', {'generation': build.name})
        except BaseException:
            # Keep logs for diagnosis; never replace the previous installed version on failure.
            print('Incomplete installation (not activated):', build, flush=True)
            raise
        print('Everyday app installed:', build, flush=True)
        print('Run npm run browser:dev to open it. If already open, quit and reopen when ready.', flush=True)
        return build


def launch_command(repository, build, extra=()):
    port = os.environ.get('HYDRA_DEBUG_PORT', '9222')
    if not port.isascii() or not port.isdecimal() or not 1 <= int(port) <= 65535:
        raise RuntimeError('HYDRA_DEBUG_PORT must be an integer from 1 to 65535')
    # Avoid overriding the stable runtime or the user's normal profile through CLI flags.
    protected = ('--user-data-dir', '--hydra-ui-dir', '--hydra-agent-runtime')
    if any(arg.split('=', 1)[0] in protected for arg in extra):
        raise RuntimeError('Everyday app profile and runtime paths are fixed; use a task app for isolated testing.')
    return [str(binary(build)), f'--user-data-dir={repository}/.local/profile',
            '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
            f'--hydra-ui-dir={build}/ui', f'--hydra-agent-runtime={build}/agents',
            '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
            f'--remote-debugging-port={port}', '--no-first-run', '--restore-last-session', *extra]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['run', 'update'])
    parser.add_argument('--allow-large-build', action='store_true')
    args, extra = parser.parse_known_args()
    child = None
    def cancel(_signum, _frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, cancel)
    try:
        if args.action == 'update':
            if extra:
                parser.error('Unrecognized update arguments: ' + ' '.join(extra))
            install(REPOSITORY, args.allow_large_build)
            return 0
        build = installed(REPOSITORY)
        if build is None:
            print('Installing the first everyday app snapshot…', flush=True)
            build = install(REPOSITORY, args.allow_large_build)
        print('Launching stable everyday app:', build, flush=True)
        child = subprocess.Popen(launch_command(REPOSITORY, build, extra), cwd=build)
        return child.wait()
    except (RuntimeError, OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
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

"""Install and launch a stable everyday Hydra runtime independent of build output."""
import argparse
from pathlib import Path
import plistlib
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import uuid

from shared_build import execute, prepare
from shared_build_state import atomic_json, build_lock, source_identity
from task_build_clone import clone_tree, snapshot
from task_build_sign import sign
from everyday_launcher import executable, installed, launch_command

REPOSITORY = Path(__file__).resolve().parents[3]
LAUNCHER = Path.home() / 'Applications/Hydra.app'
LAUNCHER_ID = 'dev.hydra.Hydra.launcher'
LAUNCHER_SCRIPT = Path(__file__).resolve().with_name('everyday_launcher.py')
ICON = Path(__file__).resolve().parents[1] / 'overlay/chrome/app/theme/hydra/mac/app.icns'
LSREGISTER = ('/System/Library/Frameworks/CoreServices.framework/Frameworks/'
              'LaunchServices.framework/Support/lsregister')


def require_owned_links(root):
    for path in root.rglob('*'):
        if path.is_symlink() and not path.resolve().is_relative_to(root.resolve()):
            raise RuntimeError(f'Everyday runtime contains an external symlink: {path}')


def launcher_files(repository):
    """Return the launcher bundle contents; the snapshot is resolved at open time."""
    info = {
        'CFBundleDevelopmentRegion': 'en', 'CFBundleDisplayName': 'Hydra', 'CFBundleExecutable': 'Hydra',
        'CFBundleIconFile': 'app.icns', 'CFBundleIdentifier': LAUNCHER_ID, 'CFBundleInfoDictionaryVersion': '6.0',
        'CFBundleName': 'Hydra', 'CFBundlePackageType': 'APPL', 'CFBundleShortVersionString': '1.0',
        'CFBundleVersion': '1', 'LSApplicationCategoryType': 'public.app-category.productivity',
        'LSMinimumSystemVersion': '12.0', 'LSUIElement': True, 'NSHighResolutionCapable': True,
    }
    # Absolute interpreter and isolated mode: no shell profile, PATH, or PYTHON* variables.
    script = ('#!/bin/sh\n# Opens the everyday Hydra snapshot; install or repair with npm run browser:launcher.\n'
              'exec /usr/bin/python3 -I "$(dirname "$0")/../Resources/launcher.py" '
              f'--repository {shlex.quote(str(repository))}\n')
    return {
        'Contents/Info.plist': plistlib.dumps(info),
        'Contents/PkgInfo': b'APPL????',
        'Contents/MacOS/Hydra': script.encode(),
        'Contents/Resources/launcher.py': LAUNCHER_SCRIPT.read_bytes(),
        'Contents/Resources/app.icns': ICON.read_bytes(),
    }


def bundle_id(app):
    try:
        with (app / 'Contents/Info.plist').open('rb') as handle:
            return plistlib.load(handle).get('CFBundleIdentifier')
    except (OSError, ValueError, plistlib.InvalidFileException):
        return None


def tool(command, check=True):
    return subprocess.run([str(part) for part in command], check=check, capture_output=True, text=True)


def install_launcher(repository, destination=LAUNCHER):
    """Install or repair the Spotlight/Raycast launcher; idempotent and build-free."""
    if (repository / '.git').is_file():
        raise RuntimeError('Install the Hydra launcher from the main checkout, not a worktree.')
    files = launcher_files(repository)
    if destination.is_symlink() or (destination.exists() and bundle_id(destination) != LAUNCHER_ID):
        raise RuntimeError(f'Refusing to replace {destination}: it is not the Hydra launcher '
                           f'({LAUNCHER_ID}). Move it away, then run npm run browser:launcher.')
    current = destination.exists() and all(
        (destination / name).is_file() and (destination / name).read_bytes() == data
        for name, data in files.items()) and tool(
        ['codesign', '--verify', '--strict', destination], check=False).returncode == 0
    if not current:
        destination.parent.mkdir(parents=True, exist_ok=True)
        staging = Path(tempfile.mkdtemp(prefix='.Hydra-launcher-', dir=destination.parent))
        try:
            app = staging / destination.name
            for name, data in files.items():
                (app / name).parent.mkdir(parents=True, exist_ok=True)
                (app / name).write_bytes(data)
            (app / 'Contents/MacOS/Hydra').chmod(0o755)
            tool(['codesign', '--force', '--sign', '-', '--timestamp=none', app])
            if destination.exists():
                destination.rename(staging / 'previous.app')
            app.rename(destination)
        finally:
            shutil.rmtree(staging, ignore_errors=True)
    # Registration is cheap; repeat it so a repair also refreshes Launch Services and Spotlight.
    tool([LSREGISTER, '-f', destination])
    tool(['mdimport', destination], check=False)
    print(('Hydra launcher is current: ' if current else 'Hydra launcher installed: ') + str(destination), flush=True)
    return not current


def refresh_launcher(repository):
    try:
        install_launcher(repository)
    except (RuntimeError, OSError, subprocess.SubprocessError) as error:
        # The snapshot is already active; the launcher can be repaired separately.
        print('Hydra launcher was not updated:', error, '- run npm run browser:launcher', file=sys.stderr, flush=True)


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
            for name in ('shell.js', 'shell.css', 'api.js', 'layout.js', 'agent.js', 'agent.css'):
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
    refresh_launcher(repository)
    print('Open Hydra from Spotlight or Raycast, or run npm run browser:dev. '
          'If already open, quit and reopen when ready.', flush=True)
    return build


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['run', 'update', 'launcher'])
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
        if args.action == 'launcher':
            if extra or args.allow_large_build:
                parser.error('The launcher action takes no arguments.')
            install_launcher(REPOSITORY)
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

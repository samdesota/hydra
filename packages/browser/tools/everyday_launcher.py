"""Open the everyday Hydra app from Finder, Spotlight, or Raycast.

A copy of this file is frozen into ~/Applications/Hydra.app and runs with the
system Python (3.9+), without a shell profile, npm, or the checkout's modules.
Keep it standard-library only. It never builds: it activates the running
everyday browser or launches the snapshot selected by current.json.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys

# Mirrors common.APP_LAYOUTS; snapshots built before branding contain Chromium.app.
APP_LAYOUTS = (('Hydra.app', 'Contents/MacOS/Hydra'), ('Chromium.app', 'Contents/MacOS/Chromium'))
OPEN = '/usr/bin/open'
MAIN_EXECUTABLE = re.compile(r'^/.+\.app/Contents/MacOS/[^/]+$')


def executable(build):
    out = build / '.local/chromium/src/out/Hydra'
    found = [out / bundle / binary for bundle, binary in APP_LAYOUTS if (out / bundle / binary).is_file()]
    if not found:
        return out / APP_LAYOUTS[0][0] / APP_LAYOUTS[0][1]
    return max(found, key=lambda path: path.stat().st_mtime_ns)


def installed(repository):
    """Return the snapshot selected by current.json, None if none is installed."""
    directory = repository / '.local/everyday'
    pointer = directory / 'current.json'
    if not pointer.exists():
        return None
    name = json.loads(pointer.read_text())['generation']
    if not isinstance(name, str) or Path(name).name != name or name in ('.', '..'):
        raise RuntimeError('Invalid everyday app installation pointer.')
    build = directory / 'builds' / name
    if not (build / 'ready.json').is_file() or not executable(build).is_file():
        raise RuntimeError('Everyday app installation is incomplete. Run npm run browser:update.')
    for name in ('ui/shell.js', 'ui/shell.css', 'ui/api.js', 'ui/layout.js', 'ui/agent.js', 'ui/agent.css',
                 'agents/worker.mjs', 'agents/node'):
        if not (build / name).is_file():
            raise RuntimeError(f'Everyday app is missing {name}. Run npm run browser:update.')
    return build


def profile(repository):
    return repository / '.local/profile'


def launch_command(repository, build, extra=()):
    port = os.environ.get('HYDRA_DEBUG_PORT', '9222')
    if not port.isascii() or not port.isdecimal() or not 1 <= int(port) <= 65535:
        raise RuntimeError('HYDRA_DEBUG_PORT must be an integer from 1 to 65535')
    # Avoid overriding the stable runtime or the user's normal profile through CLI flags.
    protected = ('--user-data-dir', '--hydra-ui-dir', '--hydra-agent-runtime')
    if any(arg.split('=', 1)[0] in protected for arg in extra):
        raise RuntimeError('Everyday app profile and runtime paths are fixed; use a task app for isolated testing.')
    return [str(executable(build)), f'--user-data-dir={profile(repository)}',
            '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
            f'--hydra-ui-dir={build}/ui', f'--hydra-agent-runtime={build}/agents',
            '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
            f'--remote-debugging-port={port}', '--no-first-run', '--restore-last-session', *extra]


def running_bundle(repository, entries):
    """Return the app bundle of the browser process that owns the everyday profile.

    entries are (executable, command line) pairs. Factory task browsers share the
    bundle ID but always use their worktree's own profile, so the profile flag,
    not the bundle ID, identifies everyday Hydra."""
    flag = f' --user-data-dir={profile(repository)}'
    for path, line in entries:
        # Only an app's main executable counts; helpers, shells, and `open` merely mention the flag.
        if not MAIN_EXECUTABLE.search(path) or not line.startswith(path + ' ') or ' --type=' in line:
            continue
        arguments = line[len(path):]
        index = arguments.find(flag)
        end = index + len(flag)
        if index >= 0 and (end == len(arguments) or arguments[end] == ' '):
            return bundle(path)
    return None


def processes():
    def table(field):
        output = subprocess.run(['/bin/ps', '-axww', '-o', 'pid=,' + field + '='], check=True,
                                capture_output=True, text=True).stdout
        rows = (row.strip().split(' ', 1) for row in output.splitlines() if row.strip())
        return {row[0]: row[1] if len(row) > 1 else '' for row in rows}
    executables, commands = table('comm'), table('command')
    return [(executables[pid], commands[pid]) for pid in executables if pid in commands]


def bundle(executable_path):
    return Path(executable_path).parents[2]


def open_everyday(repository, log):
    running = running_bundle(repository, processes())
    if running:
        # Like a Dock click: activates and sends a reopen event, so the browser
        # restores a minimized window or opens one when none exists. Opening by
        # path never targets a task browser with the same bundle ID elsewhere.
        subprocess.run([OPEN, str(running)], check=True, capture_output=True)
        return 'activated', running
    build = installed(repository)
    if build is None:
        raise RuntimeError('No everyday Hydra build is installed yet. '
                           f'Run npm run browser:update in {repository} to build one.')
    command = launch_command(repository, build)
    log.parent.mkdir(parents=True, exist_ok=True)
    # Launch Services gives the new app normal activation and detaches it from us.
    subprocess.run([OPEN, '-a', str(bundle(command[0])), '--stdout', str(log), '--stderr', str(log),
                    '--args', *command[1:]], check=True, capture_output=True)
    return 'launched', build


def alert(message):
    subprocess.run(['/usr/bin/osascript', '-e', 'on run argv',
                    '-e', 'display alert "Hydra could not open" message (item 1 of argv) as critical',
                    '-e', 'end run', message], capture_output=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repository', type=Path, required=True)
    args = parser.parse_args(argv)
    repository = args.repository
    log = repository / '.local/everyday/launcher.log'
    try:
        action, target = open_everyday(repository, log)
        print(f'Hydra {action}: {target}')
        return 0
    except (RuntimeError, OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        detail = getattr(error, 'stderr', None)
        message = str(error) + (f'\n{detail.decode(errors="replace").strip()}' if isinstance(detail, bytes) and detail else '')
        print('Hydra:', message, file=sys.stderr)
        alert(message)
        return 1


if __name__ == '__main__':
    sys.exit(main())

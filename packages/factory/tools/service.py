#!/usr/bin/env python3
"""Manage the local Factory development server independently of Hydra on macOS."""
import argparse
import os
from pathlib import Path
import plistlib
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[3]
LABEL = 'dev.hydra.factory'


def launchctl(*args, check=True):
    return subprocess.run(['launchctl', *args], check=check, text=True, capture_output=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['start', 'restart', 'stop', 'status'])
    args = parser.parse_args()
    if sys.platform != 'darwin':
        parser.error('Factory service management requires macOS.')
    domain = f'gui/{os.getuid()}'
    target = f'{domain}/{LABEL}'
    current = launchctl('print', target, check=False)
    loaded = current.returncode == 0
    if args.action == 'status':
        print(current.stdout or current.stderr, end='')
        return 0 if loaded else 1
    if args.action == 'start' and loaded:
        print(f'{LABEL} is already loaded. Use restart to reload its configuration.')
        return 0

    node = shutil.which('node')
    port = int(os.environ.get('FACTORY_PORT', '4310'))
    if args.action in ('start', 'restart') and not node:
        raise RuntimeError('Node 24.11+ must be on PATH.')
    plist = ROOT / '.local/factory/launchd' / f'{LABEL}.plist'
    if args.action in ('stop', 'restart') and loaded:
        pid = next((int(line.split('=', 1)[1]) for line in current.stdout.splitlines()
                    if line.strip().startswith('pid =')), None)
        launchctl('bootout', target)
        if pid:
            for _ in range(150):
                try:
                    os.kill(pid, 0)
                except ProcessLookupError:
                    break
                time.sleep(0.2)
            else:
                raise RuntimeError('Factory did not stop within 30 seconds; no replacement started.')
    if args.action == 'stop':
        print(f'{LABEL} stopped.' if loaded else f'{LABEL} is not loaded.')
        return 0

    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(('127.0.0.1', port))
        except OSError as error:
            raise RuntimeError(f'Port {port} is occupied. Stop the existing Factory process first.') from error
    env = {'PATH': os.environ['PATH'], 'HOME': str(Path.home())}
    # Preserve only documented Factory overrides, not the browser agent environment.
    for name in ('FACTORY_PORT', 'FACTORY_DATA_DIR', 'FACTORY_CODEX_BIN', 'FACTORY_CLAUDE_BIN'):
        if name in os.environ:
            env[name] = os.environ[name]
    config = {
        'Label': LABEL,
        'ProgramArguments': [node, str(ROOT / 'packages/factory/tools/dev.mjs')],
        'WorkingDirectory': str(ROOT / 'packages/factory'),
        'EnvironmentVariables': env,
        'RunAtLoad': True,
        'KeepAlive': True,
        # Detached agent session hosts must survive a Factory service shutdown.
        'AbandonProcessGroup': True,
        'ThrottleInterval': 10,
        'StandardOutPath': str(ROOT / '.logs/factory-launchd.log'),
        'StandardErrorPath': str(ROOT / '.logs/factory-launchd.log'),
    }
    plist.parent.mkdir(parents=True, exist_ok=True)
    (ROOT / '.logs').mkdir(exist_ok=True)
    with plist.open('wb') as output:
        plistlib.dump(config, output)
    launchctl('bootstrap', domain, str(plist))
    url = f'http://127.0.0.1:{port}/'
    for _ in range(150):
        try:
            with urllib.request.urlopen(url, timeout=1) as response:
                if response.status == 200:
                    print(f'{LABEL} running at {url}\nPlist: {plist}')
                    return 0
        except (urllib.error.URLError, TimeoutError):
            pass
        time.sleep(0.2)
    raise RuntimeError(f'Factory did not become ready. Inspect {ROOT / ".logs/factory-launchd.log"}')


if __name__ == '__main__':
    try:
        sys.exit(main())
    except subprocess.CalledProcessError as error:
        sys.exit(error.stderr.strip() or str(error))
    except (OSError, RuntimeError, ValueError) as error:
        sys.exit(str(error))

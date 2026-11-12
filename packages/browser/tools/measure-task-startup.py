"""Measure copying, signing, and launching a fresh task runtime without compilation."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from shared_build import execute
from shared_build_state import atomic_json, build_lock
from task_build import binary
from task_build_clone import runtime_identity, snapshot
from task_build_sign import sign


def prepare_snapshot(repository, build, measure):
    # Use the same lock, copy, signing, and manifest operations as task_build.
    # Deliberately do not call prepare(): this experiment must never compile or sync sources.
    waiting = time.monotonic()
    with build_lock(repository / '.local'):
        measure('lock-wait', lambda: None, started=waiting)
        measure('snapshot', lambda: snapshot(repository, build))
    measure('sign', lambda: sign(repository, build, execute))
    measure('publish-manifest', lambda: atomic_json(
        build / '.local/snapshot.json', {'files': runtime_identity(build)}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repository', type=Path, required=True, help='Repository containing the shared native build')
    parser.add_argument('--packaged', action='store_true', help="Use the native build's bundled UI")
    parser.add_argument('--headed', action='store_true')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[3]
    logs = root / '.logs'
    logs.mkdir(exist_ok=True)
    artifacts = Path(tempfile.mkdtemp(prefix='task-startup-timing-', dir=logs))
    build = artifacts / 'runtime'
    report = {'repository': str(args.repository.resolve()), 'runtime': str(build),
              'compilation': 'not invoked', 'stages': {}, 'status': 'running'}
    print('Fresh task measurement:', artifacts, flush=True)
    os.environ['HYDRA_TIMINGS'] = '1'

    def measure(name, action, started=None):
        started = time.monotonic() if started is None else started
        try:
            return action()
        finally:
            report['stages'][name] = round(time.monotonic() - started, 6)
            atomic_json(artifacts / 'results.json', report)
            print(f"Task stage {name}: {report['stages'][name]:.3f}s", flush=True)

    try:
        prepare_snapshot(args.repository.resolve(), build, measure)
        # The probe launches this NEW copy first, then relaunches the SAME copy/profile.
        command = ['node', str(Path(__file__).with_name('measure-startup.mjs'))]
        command += ['--packaged'] if args.packaged else []
        command += ['--headed'] if args.headed else []
        subprocess.run(command, cwd=root, check=True, env={**os.environ,
            'HYDRA_TEST_BINARY': str(binary(build)),
            'HYDRA_STARTUP_ARTIFACTS': str(artifacts / 'startup'),
            'HYDRA_STARTUP_TIMEOUT_SECONDS': '300'})
        report['startup'] = json.loads((artifacts / 'startup/results.json').read_text())
        report['freshTaskSeconds'] = round(sum(report['stages'].values()) +
                                           report['startup'][0]['shellReadySeconds'], 6)
        report['status'] = 'ok'
        return 0
    except (Exception, KeyboardInterrupt) as error:
        report['status'] = 'failed'
        report['error'] = str(error)
        print('Measurement failed:', error, file=sys.stderr)
        return 130 if isinstance(error, KeyboardInterrupt) else 1
    finally:
        atomic_json(artifacts / 'results.json', report)
        print('Task measurement results:', artifacts / 'results.json', flush=True)


if __name__ == '__main__':
    sys.exit(main())

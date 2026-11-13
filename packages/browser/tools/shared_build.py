"""Prepare/reuse the shared native browser for a task, auto-building only small plans."""
import argparse
import json
import os
from pathlib import Path
import shlex
import signal
import subprocess
import sys
import time

from common import APP_LAYOUTS, built_app
from shared_build_state import (atomic_json, build_lock, checkout_identity, read_receipt,
                               receipt_matches, record_success, require_compatible, source_identity)
from stage_timing import stage
from shared_build_sync import synchronize
from shared_build_plan import estimate, timings
from shared_build_transaction import Preparation


def execute(command, cwd, log, timeout=None):
    """Keep logs bounded in Factory; terminate the entire native process tree on cancellation."""
    with stage('native.command', command=[str(a) for a in command], log=str(log)):
        return _execute(command, cwd, log, timeout)


def _execute(command, cwd, log, timeout=None):
    log.parent.mkdir(parents=True, exist_ok=True)
    print('Build log:', log, flush=True)
    with log.open('w') as output:
        child = subprocess.Popen([str(a) for a in command], cwd=cwd, stdout=output,
                                 stderr=subprocess.STDOUT, start_new_session=True,
                                 env={**os.environ, 'DEPOT_TOOLS_UPDATE': '0'})
        try:
            deadline = time.monotonic() + timeout if timeout else None
            while True:
                try:
                    code = child.wait(timeout=min(15, max(0.01, deadline - time.monotonic())) if deadline else 15)
                    break
                except subprocess.TimeoutExpired:
                    if deadline and time.monotonic() >= deadline:
                        raise RuntimeError('Automatic build exceeded its time budget and was stopped. Run again with --allow-large-build to finish it.')
                    print('Native build is still running…', flush=True)
            if code:
                tail = log.read_text(errors='replace')[-4000:]
                raise RuntimeError(f'Native build command failed ({code}).\n{tail}\nFull log: {log}')
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGINT)
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
    return log.read_text(errors='replace')


def running_browser(repository):
    # A lease covers the short interval between spawn and exec while the build lock is held.
    for lease in (repository / '.local/shared-build/running').glob('*'):
        try:
            os.kill(int(lease.name), 0)
            return True
        except ProcessLookupError:
            lease.unlink(missing_ok=True)
        except ValueError:
            continue
    processes = subprocess.check_output(['ps', '-axo', 'command='], text=True).splitlines()
    paths = [str(directory / bundle / executable)
             for directory in (repository / '.local/chromium/src/out/Hydra',
                               Path.home() / 'Library/Caches/Hydra/Development')
             for bundle, executable in APP_LAYOUTS]
    return any(line.strip() == p or line.strip().startswith(p + ' ') for line in processes for p in paths)


def prepare(repository, worktree, budget=180, allow_large=False, preview=False, on_ready=lambda: None,
            retry_command=None):
    root = worktree / 'packages/browser'
    local = repository / '.local'
    src = local / 'chromium/src'
    out = src / 'out/Hydra'
    if not built_app(out)[1].is_file() or not (local / 'applied.json').is_file():
        raise RuntimeError('The shared Chromium build is not installed. Build it manually before Run app.')
    with build_lock(local):
        identity = source_identity(root)
        require_compatible(root, src, identity)
        with Preparation(repository, root, local, src, identity) as preparation:
            applied, texts = synchronize(repository, root, local, src, identity)
            checkout = checkout_identity(src, applied, texts)
            receipt = read_receipt(local)
            if receipt_matches(receipt, identity, checkout, src):
                print('Native browser is up to date; reusing the successful build.', flush=True)
                preparation.keep = True
                return on_ready()
            # Old receipts may have mistaken a dry-run manifest regeneration for a
            # clean build. Never leave one reusable if preparation fails.
            (local / 'shared-build/success.json').unlink(missing_ok=True)
            history = timings(out)  # Read before dry-run rotates build logs.
            stamp = time.strftime('%Y%m%d-%H%M%S') + '-' + str(os.getpid())
            log = repository / '.logs' / (stamp + '-shared-build-preview.log')
            # Siso -n only simulates GN regeneration and can report zero build steps
            # against the stale graph. Generate the real graph before previewing it.
            preparation.restore_graph = lambda: execute([src / 'buildtools/mac/gn', 'gen', 'out/Hydra'], src,
                    repository / '.logs' / (stamp + '-shared-build-rollback-gn.log'), timeout=60)
            execute([src / 'buildtools/mac/gn', 'gen', 'out/Hydra'], src,
                    repository / '.logs' / (stamp + '-shared-build-gn.log'), timeout=60)
            command = [local / 'depot_tools/autoninja', '-C', 'out/Hydra', '--fast_local']
            # Siso goes --quiet under agent env, hiding the steps the estimate parses.
            output = execute([*command, '-n', '--quiet=false', 'chrome'], src, log, timeout=60)
            plan = estimate(output, history, budget)
            atomic_json(local / 'shared-build/last-plan.json', {**plan, 'worktree': str(worktree), 'log': str(log)})
            if not plan['steps']:
                # Bootstrap an existing successful build without blindly trusting a matching source tree.
                if source_identity(root) != identity or checkout_identity(src, applied, texts) != checkout:
                    raise RuntimeError('Native sources changed during the preview. Run app again.')
                record_success(local, identity, checkout, src)
                print('Native build preview is clean; no rebuild needed.', flush=True)
                preparation.keep = True
                return on_ready()
            print(f"Native rebuild: {plan['steps']} preview steps, {plan['compiles']} C++ compilations; " +
                  (f"estimated {plan['seconds']} seconds including a relink allowance (estimate, not a guarantee)."
                   if plan['seconds'] is not None else 'duration unknown; automatic rebuild is disabled for this plan.'), flush=True)
            if preview:
                print('Preview only; no compilation started.', flush=True)
                return
            if not plan['fast'] and not allow_large:
                retry = retry_command or shlex.join([sys.executable, str(Path(__file__).resolve()), '--repository', str(repository),
                                    '--worktree', str(worktree), '--allow-large-build'])
                raise RuntimeError(f'This build is large or uncertain; automatic limit is {budget}s. No app was launched. To build explicitly:\n{retry}')
            if running_browser(repository):
                raise RuntimeError('A Hydra process is running directly from the shared Chromium output (.local/chromium/src/out/Hydra) or Library/Caches/Hydra/Development. Quit it before rebuilding; `pgrep -fl out/Hydra/` lists them. Apps launched from task or everyday snapshots and test browsers from .local/test-runtimes can stay open.')
            (local / 'shared-build/success.json').unlink(missing_ok=True)
            # From here onward compilation may modify outputs: never restore an old receipt.
            preparation.keep = True
            print('Building shared native browser…', flush=True)
            execute([*command, 'chrome'], src, repository / '.logs' / (stamp + '-shared-build.log'),
                    timeout=None if allow_large else budget)
            if source_identity(root) != identity or checkout_identity(src, applied, texts) != checkout:
                raise RuntimeError('Native sources changed during compilation. Run app again to build the current version.')
            record_success(local, identity, checkout, src)
            print('Native build succeeded and was saved for reuse.', flush=True)
            return on_ready()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repository', type=Path, required=True)
    parser.add_argument('--worktree', type=Path, required=True)
    parser.add_argument('--allow-large-build', action='store_true')
    parser.add_argument('--estimate', action='store_true')
    parser.add_argument('--launch', action='store_true')
    options = parser.parse_args()
    # Factory sends SIGTERM to action groups. Forward cancellation to the separate build group.
    def cancelled(_signum, _frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, cancelled)
    browser = None
    lease = None
    def launch():
        nonlocal browser, lease
        if not options.launch or options.estimate:
            return
        worktree = options.worktree.resolve()
        binary = built_app(options.repository.resolve() / '.local/chromium/src/out/Hydra')[1]
        profile = worktree / '.local/factory-app-profile'
        profile.mkdir(parents=True, exist_ok=True)
        args = [str(binary), f'--user-data-dir={profile}',
                '--enable-features=Webium,SurfaceEmbed,ExtensionsMenuAccessControl',
                f'--hydra-ui-dir={worktree}/.local/ui-dev',
                '--disable-features=WebUIInProcessResourceLoading,WebUIInProcessResourceLoadingV2',
                '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check']
        runtime = worktree / '.local/agents-worker'
        if runtime.is_dir():
            args.append(f'--hydra-agent-runtime={runtime}')
        print('Launching task UI:', worktree, flush=True)
        browser = subprocess.Popen([*args, '--restore-last-session'], cwd=worktree)
        lease = options.repository.resolve() / '.local/shared-build/running' / str(browser.pid)
        lease.parent.mkdir(parents=True, exist_ok=True)
        lease.write_text(str(worktree))
    try:
        prepare(options.repository.resolve(), options.worktree.resolve(),
                allow_large=options.allow_large_build, preview=options.estimate, on_ready=launch)
        if browser:
            return browser.wait()
    except (RuntimeError, OSError, subprocess.SubprocessError, ValueError) as error:
        print('Hydra:', error, file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print('Shared build cancelled.', file=sys.stderr)
        return 130
    finally:
        if browser and browser.poll() is None:
            browser.terminate()
            try:
                browser.wait(timeout=5)
            except subprocess.TimeoutExpired:
                browser.kill()
                browser.wait()
        if lease:
            lease.unlink(missing_ok=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())

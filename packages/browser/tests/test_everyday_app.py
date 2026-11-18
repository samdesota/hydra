"""Everyday installs freeze resources and publish atomically without touching profiles."""
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import everyday_app as app
import everyday_launcher as launcher
from shared_build_state import atomic_json
import task_build


class EverydayAppTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.repo = Path(self.temp.name).resolve()
        (self.repo / '.local/ui-dev').mkdir(parents=True)
        for name in ('shell.js', 'shell.css', 'api.js', 'layout.js', 'agent.js', 'agent.css'):
            (self.repo / '.local/ui-dev' / name).write_text('version one')
        (self.repo / '.local/profile').mkdir()
        (self.repo / '.local/profile/History').write_text('keep history')

    def fake_snapshot(self, repository, build):
        executable = app.executable(build)
        executable.parent.mkdir(parents=True)
        executable.write_text('native')

    def fake_execute(self, command, cwd, log):
        if '--package' in command:
            destination = Path(command[-1]); destination.mkdir()
            for name in ('node', 'worker.mjs'):
                (destination / name).write_text('packaged runtime')

    def install(self):
        with patch.object(app, 'prepare', side_effect=lambda *a, **kw: kw['on_ready']()), patch.object(
                app, 'snapshot', side_effect=self.fake_snapshot), patch.object(
                app, 'source_identity', return_value={'revision': 1}), patch.object(
                app, 'execute', side_effect=self.fake_execute), patch.object(app, 'sign'), patch.object(
                app, 'refresh_launcher') as refresh:
            build = app.install(self.repo)
            refresh.assert_called_once_with(self.repo)
            return build

    def test_update_freezes_files_preserves_previous_app_and_profile(self):
        first = self.install()
        (self.repo / '.local/ui-dev/shell.js').write_text('version two')
        self.assertEqual(app.installed(self.repo), first)
        self.assertEqual((first / 'ui/shell.js').read_text(), 'version one')
        second = self.install()
        self.assertNotEqual(first, second)
        self.assertEqual(app.installed(self.repo), second)
        self.assertEqual((first / 'ui/shell.js').read_text(), 'version one')
        self.assertEqual((second / 'ui/shell.js').read_text(), 'version two')
        self.assertEqual((self.repo / '.local/profile/History').read_text(), 'keep history')
        command = app.launch_command(self.repo, second)
        self.assertIn(f'--user-data-dir={self.repo}/.local/profile', command)
        self.assertIn(f'--hydra-ui-dir={second}/ui', command)
        self.assertIn(f'--hydra-agent-runtime={second}/agents', command)
        self.assertNotIn(str(self.repo / '.local/ui-dev'), ' '.join(command))

    def test_failed_update_preserves_installed_version(self):
        first = self.install()
        with patch.object(app, 'source_identity', return_value={}), patch.object(
                app, 'prepare', side_effect=RuntimeError('compile failed')):
            with self.assertRaisesRegex(RuntimeError, 'compile failed'):
                app.install(self.repo)
        self.assertEqual(app.installed(self.repo), first)

    def test_packaging_failure_never_switches_current_version(self):
        first = self.install()
        with patch.object(app, 'prepare', side_effect=lambda *a, **kw: kw['on_ready']()), patch.object(
                app, 'snapshot', side_effect=self.fake_snapshot), patch.object(
                app, 'source_identity', return_value={}), patch.object(
                app, 'execute', side_effect=RuntimeError('package failed')):
            with self.assertRaisesRegex(RuntimeError, 'package failed'):
                app.install(self.repo)
        self.assertEqual(app.installed(self.repo), first)

    def test_normal_launch_never_builds_or_updates(self):
        first = self.install()
        (self.repo / '.local/ui-dev/shell.js').write_text('uninstalled edit')
        with patch.object(app, 'REPOSITORY', self.repo), patch.object(sys, 'argv', ['app', 'run']), patch.object(
                app, 'install', side_effect=AssertionError('must not install')), patch.object(
                app.subprocess, 'Popen') as spawn:
            spawn.return_value.wait.return_value = 0
            spawn.return_value.poll.return_value = 0
            self.assertEqual(app.main(), 0)
            self.assertEqual(spawn.call_args.args[0][0], str(app.executable(first)))

    def test_missing_install_is_distinct_from_damaged_install(self):
        self.assertIsNone(app.installed(self.repo))
        first = self.install()
        (first / 'agents/node').unlink()
        with self.assertRaisesRegex(RuntimeError, 'missing agents/node'):
            app.installed(self.repo)

    def test_packaged_runtime_rejects_live_symlinks(self):
        root = self.repo / 'agents'; root.mkdir()
        (root / 'node_modules').symlink_to(self.repo / 'node_modules')
        with self.assertRaisesRegex(RuntimeError, 'external symlink'):
            app.require_owned_links(root)

    def test_pointer_cannot_escape_install_directory(self):
        atomic_json(self.repo / '.local/everyday/current.json', {'generation': '../../shared'})
        with self.assertRaisesRegex(RuntimeError, 'pointer'):
            app.installed(self.repo)

    def test_launch_cannot_override_frozen_resources(self):
        with self.assertRaisesRegex(RuntimeError, 'fixed'):
            app.launch_command(self.repo, self.repo / 'snapshot', ['--hydra-ui-dir=/tmp/live'])


class LauncherTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.repo = Path(self.temp.name).resolve() / 'repo'
        (self.repo / '.git').mkdir(parents=True)
        self.destination = Path(self.temp.name).resolve() / 'Applications/Hydra.app'
        self.calls = []

    def fake_tool(self, command, check=True):
        self.calls.append([str(part) for part in command])
        return subprocess.CompletedProcess(command, 0, '', '')

    def install_launcher(self):
        with patch.object(app, 'tool', side_effect=self.fake_tool):
            return app.install_launcher(self.repo, self.destination)

    def snapshot(self, name):
        build = self.repo / '.local/everyday/builds' / name
        executable = build / '.local/chromium/src/out/Hydra/Hydra.app/Contents/MacOS/Hydra'
        for path in (executable, build / 'ready.json', build / 'ui/shell.js', build / 'ui/shell.css',
                     build / 'ui/api.js', build / 'ui/layout.js', build / 'ui/agent.js', build / 'ui/agent.css',
                     build / 'agents/worker.mjs', build / 'agents/node'):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(name)
        atomic_json(self.repo / '.local/everyday/current.json', {'generation': name})
        return build

    def test_launcher_bundle_is_distinct_and_resolves_snapshot_at_open_time(self):
        self.assertTrue(self.install_launcher())
        with (self.destination / 'Contents/Info.plist').open('rb') as handle:
            info = plistlib.load(handle)
        self.assertEqual(info['CFBundleIdentifier'], 'dev.hydra.Hydra.launcher')
        self.assertEqual((info['CFBundleName'], info['CFBundleExecutable']), ('Hydra', 'Hydra'))
        script = (self.destination / 'Contents/MacOS/Hydra').read_text()
        self.assertIn('exec /usr/bin/python3 -I', script)
        self.assertIn(f'--repository {self.repo}', script)
        self.assertNotIn('builds/', script)
        self.assertEqual((self.destination / 'Contents/Resources/launcher.py').read_bytes(),
                         app.LAUNCHER_SCRIPT.read_bytes())
        self.assertTrue(any(call[0] == app.LSREGISTER for call in self.calls))

    def test_reinstall_is_idempotent_and_repairs_changes(self):
        self.install_launcher()
        self.calls.clear()
        self.assertFalse(self.install_launcher())
        self.assertFalse(any(call[0] == 'codesign' and '--force' in call for call in self.calls))
        (self.destination / 'Contents/MacOS/Hydra').write_text('#!/bin/sh\nexit 1\n')
        self.assertTrue(self.install_launcher())
        self.assertIn('/usr/bin/python3', (self.destination / 'Contents/MacOS/Hydra').read_text())
        self.assertEqual([path.name for path in self.destination.parent.iterdir()], ['Hydra.app'])

    def test_launcher_never_replaces_another_app(self):
        (self.destination / 'Contents').mkdir(parents=True)
        (self.destination / 'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': 'dev.hydra.Hydra'}))
        with self.assertRaisesRegex(RuntimeError, 'Refusing to replace'):
            self.install_launcher()
        self.assertEqual(app.bundle_id(self.destination), 'dev.hydra.Hydra')

    def test_launcher_is_installed_only_from_main_checkout(self):
        (self.repo / '.git').rmdir()
        (self.repo / '.git').write_text('gitdir: elsewhere')
        with self.assertRaisesRegex(RuntimeError, 'main checkout'):
            self.install_launcher()

    def test_running_everyday_browser_is_distinguished_from_task_browsers(self):
        everyday = '/r/.local/everyday/builds/a/.local/chromium/src/out/Hydra/Hydra.app'
        task = '/r/.local/task-builds/t/builds/b/.local/chromium/src/out/Hydra/Hydra.app'
        repo = Path('/r')
        helper = f'{everyday}/Contents/Frameworks/Hydra Helper.app/Contents/MacOS/Hydra Helper'
        def entry(executable, arguments):
            return executable, f'{executable} {arguments}'
        entries = [
            entry(f'{task}/Contents/MacOS/Hydra', '--user-data-dir=/r/.local/factory/db/worktrees/w/.local/factory-app-profile'),
            entry(helper, '--type=renderer --user-data-dir=/r/.local/profile'),
            entry(f'{task}/Contents/MacOS/Hydra', '--user-data-dir=/r/.local/profile-copy'),
            entry('/usr/bin/open', f'-a {everyday} --args --user-data-dir=/r/.local/profile'),
            entry('/bin/zsh', f'-c "{everyday}/Contents/MacOS/Hydra --user-data-dir=/r/.local/profile"'),
        ]
        self.assertIsNone(launcher.running_bundle(repo, entries))
        entries.append(entry(f'{everyday}/Contents/MacOS/Hydra', '--user-data-dir=/r/.local/profile --no-first-run'))
        self.assertEqual(launcher.running_bundle(repo, entries), Path(everyday))

    def test_open_activates_running_instance_without_launching(self):
        running = Path('/x/Hydra.app')
        main = f'{running}/Contents/MacOS/Hydra'
        with patch.object(launcher, 'processes', return_value=[
                (main, f'{main} --user-data-dir={self.repo}/.local/profile')]), patch.object(
                launcher.subprocess, 'run') as run, patch.object(launcher, 'installed',
                                                                 side_effect=AssertionError('must not resolve')):
            self.assertEqual(launcher.open_everyday(self.repo, self.repo / 'log'), ('activated', running))
        run.assert_called_once_with(['/usr/bin/open', str(running)], check=True, capture_output=True)

    def test_open_launches_current_snapshot_after_each_update(self):
        for name in ('first', 'second'):
            build = self.snapshot(name)
            with patch.object(launcher, 'processes', return_value=[]), patch.object(launcher.subprocess, 'run') as run:
                self.assertEqual(launcher.open_everyday(self.repo, self.repo / 'log'), ('launched', build))
            command = run.call_args.args[0]
            self.assertEqual(command[:3], ['/usr/bin/open', '-a', str(build / '.local/chromium/src/out/Hydra/Hydra.app')])
            arguments = command[command.index('--args') + 1:]
            self.assertEqual(arguments, launcher.launch_command(self.repo, build)[1:])
            self.assertIn(f'--hydra-ui-dir={build}/ui', arguments)

    def test_missing_build_shows_error_and_never_builds(self):
        with patch.object(launcher, 'processes', return_value=[]), patch.object(
                launcher, 'alert') as alert, patch.object(launcher.subprocess, 'run') as run:
            self.assertEqual(launcher.main(['--repository', str(self.repo)]), 1)
        self.assertIn('npm run browser:update', alert.call_args.args[0])
        run.assert_not_called()

    def test_launcher_resolves_same_executable_as_task_builds(self):
        build = self.snapshot('only')
        self.assertEqual(launcher.executable(build), task_build.binary(build))


if __name__ == '__main__':
    unittest.main()

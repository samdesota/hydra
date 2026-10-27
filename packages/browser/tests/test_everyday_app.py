"""Everyday installs freeze resources and publish atomically without touching profiles."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import everyday_app as app
from shared_build_state import atomic_json


class EverydayAppTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.repo = Path(self.temp.name).resolve()
        (self.repo / '.local/ui-dev').mkdir(parents=True)
        for name in ('shell.js', 'shell.css', 'api.js', 'layout.js'):
            (self.repo / '.local/ui-dev' / name).write_text('version one')
        (self.repo / '.local/profile').mkdir()
        (self.repo / '.local/profile/History').write_text('keep history')

    def fake_snapshot(self, repository, build):
        executable = app.binary(build)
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
                app, 'execute', side_effect=self.fake_execute), patch.object(app, 'sign'):
            return app.install(self.repo)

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
            self.assertEqual(spawn.call_args.args[0][0], str(app.binary(first)))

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


if __name__ == '__main__':
    unittest.main()

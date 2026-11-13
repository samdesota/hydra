"""Test browsers run from immutable snapshots, so they never block shared rebuilds."""
import io
import os
from pathlib import Path
import subprocess
import sys
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import test_shared_build as fixtures
import shared_build
import test_runtime
from shared_build_state import build_lock

DEPS = 'Hydra.app/\nlibchrome_dll.dylib\n'


@unittest.skipUnless(sys.platform == 'darwin', 'Native snapshots require macOS/APFS')
class TestRuntimeTest(unittest.TestCase):
    def setUp(self):
        fixtures.SharedBuildTest.setUp(self)
        self.out = self.src / 'out/Hydra'
        self.runtimes = self.local / 'test-runtimes'

    def resolve(self, **options):
        with patch('task_build_clone.subprocess.check_output', return_value=DEPS), \
                patch('test_runtime.subprocess.run') as self.warmed:
            return test_runtime.resolve(self.repository, log=io.StringIO(), **options)

    def rebuild(self):
        binary = self.out / 'Hydra.app/Contents/MacOS/Hydra'
        binary.write_text('relinked binary')
        os.utime(binary, ns=(time.time_ns(), time.time_ns() + 10**9))

    def test_binary_resolves_to_reused_snapshot_outside_shared_output(self):
        binary = self.resolve()
        self.assertTrue(binary.is_relative_to(self.runtimes.resolve()))
        self.assertEqual(binary.read_text(), 'binary')
        self.assertFalse(binary.samefile(self.out / 'Hydra.app/Contents/MacOS/Hydra'))
        self.warmed.assert_called_once()
        self.assertEqual(self.warmed.call_args.args[0], [str(binary), '--version'])
        with patch('test_runtime.snapshot') as copied:
            self.assertEqual(self.resolve(), binary)
        copied.assert_not_called()
        self.warmed.assert_not_called()  # Validated once per snapshot.

    def test_rebuilt_output_gets_new_snapshot_without_touching_old_one(self):
        first = self.resolve()
        self.rebuild()
        second = self.resolve()
        self.assertNotEqual(first, second)
        self.assertEqual(second.read_text(), 'relinked binary')
        self.assertEqual(first.read_text(), 'binary')  # Recent snapshots are retained for running browsers.

    def test_running_shared_build_uses_previous_snapshot_without_waiting(self):
        first = self.resolve()
        self.rebuild()
        with build_lock(self.local), patch('test_runtime.snapshot') as copied:
            self.assertEqual(self.resolve(), first)
        copied.assert_not_called()

    def test_running_shared_build_without_snapshot_fails_clearly(self):
        with build_lock(self.local):
            with self.assertRaisesRegex(RuntimeError, 'shared native build is running'):
                self.resolve()

    def test_cleanup_removes_only_stale_unused_snapshots(self):
        self.runtimes.mkdir(parents=True)
        def make(name, age):
            directory = self.runtimes / name
            (directory / '.local').mkdir(parents=True)
            (directory / '.local/snapshot.json').write_text('{}')
            marker = directory / '.local/last-used'
            marker.touch()
            os.utime(marker, (time.time() - age, time.time() - age))
            return directory
        current, recent, kept = make('current', 9999), make('recent', 1), make('kept', 7000)
        stale, running = make('stale', 8000), make('running', 9000)
        lines = [f'{running}/.local/chromium/src/out/Hydra/Hydra.app/Contents/MacOS/Hydra --headless']
        test_runtime.cleanup(self.runtimes, 'current', lines=lines)
        self.assertEqual(sorted(p.name for p in self.runtimes.iterdir()), ['current', 'kept', 'recent', 'running'])
        self.assertFalse(stale.exists())

    def test_explicit_binary_outside_shared_output_is_used_unchanged(self):
        result = subprocess.run([sys.executable, str(Path(test_runtime.__file__)), '--worktree', str(self.repository),
                                 '--binary', '/bin/sleep'], capture_output=True, text=True, check=True)
        self.assertEqual(result.stdout.strip(), '/bin/sleep')

    def test_shared_build_guard_ignores_test_runtime_browsers(self):
        binary = self.resolve()
        ps = f'{binary} --headless --user-data-dir=/tmp/profile\n'
        with patch('shared_build.subprocess.check_output', return_value=ps):
            self.assertFalse(shared_build.running_browser(self.repository))
        shared = self.out / 'Hydra.app/Contents/MacOS/Hydra'
        with patch('shared_build.subprocess.check_output', return_value=f'{shared} --headless\n'):
            self.assertTrue(shared_build.running_browser(self.repository))


if __name__ == '__main__':
    unittest.main()

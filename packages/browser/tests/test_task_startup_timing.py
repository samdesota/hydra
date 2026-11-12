"""The fresh-task probe must copy under lock, sign privately, and never compile."""
from contextlib import contextmanager
import importlib.util
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[1] / 'tools'
sys.path.insert(0, str(TOOLS))
spec = importlib.util.spec_from_file_location('measure_task_startup', TOOLS / 'measure-task-startup.py')
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


class TaskStartupTimingTest(unittest.TestCase):
    def test_snapshot_lock_is_released_before_signing_and_publication(self):
        events = []
        @contextmanager
        def lock(local):
            self.assertEqual(local, Path('/repository/.local'))
            events.append('locked')
            try:
                yield
            finally:
                events.append('unlocked')
        def measure(name, action, **options):
            events.append(name)
            return action()
        with patch.object(probe, 'build_lock', side_effect=lock), patch.object(
                probe, 'snapshot', side_effect=lambda *a: events.append('copy')), patch.object(
                probe, 'sign', side_effect=lambda *a: events.append('codesign')), patch.object(
                probe, 'runtime_identity', return_value={'app': [1, 2]}), patch.object(
                probe, 'atomic_json') as publish, patch('shared_build.prepare', side_effect=AssertionError('must not build')):
            probe.prepare_snapshot(Path('/repository'), Path('/isolated'), measure)
        self.assertEqual(events, ['locked', 'lock-wait', 'snapshot', 'copy', 'unlocked',
                                  'sign', 'codesign', 'publish-manifest'])
        publish.assert_called_once_with(Path('/isolated/.local/snapshot.json'), {'files': {'app': [1, 2]}})

    def test_copy_failure_releases_lock_and_does_not_sign_or_publish(self):
        with patch.object(probe, 'build_lock') as lock, patch.object(
                probe, 'snapshot', side_effect=RuntimeError('copy failed')), patch.object(
                probe, 'sign') as sign, patch.object(probe, 'atomic_json') as publish:
            with self.assertRaisesRegex(RuntimeError, 'copy failed'):
                probe.prepare_snapshot(Path('/repository'), Path('/isolated'), lambda name, action, **kw: action())
        lock.return_value.__exit__.assert_called_once()
        sign.assert_not_called()
        publish.assert_not_called()

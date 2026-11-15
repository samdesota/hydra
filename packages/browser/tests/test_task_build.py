"""Shared compilation queues requests; published runtimes remain independent."""
import json
import shutil
from pathlib import Path
import sys
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import test_shared_build as fixtures
import shared_build
import task_build
from task_build_clone import clone_tree, snapshot, valid_snapshot
from shared_build_state import build_lock


@unittest.skipUnless(sys.platform == 'darwin', 'Native snapshots require macOS/APFS')
class TaskBuildTest(unittest.TestCase):
    def setUp(self):
        fixtures.SharedBuildTest.setUp(self)

    def builder(self, repository, worktree, **options):
        self.assertEqual(repository, self.repository)
        with build_lock(repository / '.local'):
            options['on_ready']()

    def prepare(self, **options):
        with patch('task_build.prepare', side_effect=self.builder), patch('task_build.sign'), patch(
                'task_build_clone.subprocess.check_output', return_value='Hydra.app/\nlibchrome_dll.dylib\n'):
            task_build.prepare_task(self.repository, self.repository, **options)
        return task_build.location(self.repository, self.repository)[1]

    def test_snapshot_excludes_sources_objects_and_owns_libraries(self):
        build = self.prepare()
        out = build / '.local/chromium/src/out/Hydra'
        self.assertFalse((out / 'obj').exists())
        self.assertFalse((build / '.local/chromium/src/native').exists())
        shared = self.src / 'out/Hydra/libchrome_dll.dylib'
        self.assertNotEqual(shared.stat().st_ino, (out / shared.name).stat().st_ino)
        shared.write_text('next branch')
        self.assertEqual((out / shared.name).read_text(), 'binary')
        self.assertTrue(valid_snapshot(build))

    def test_unchanged_task_reuses_snapshot_even_after_shared_build_changes(self):
        first = self.prepare()
        (self.src / 'out/Hydra/libchrome_dll.dylib').write_text('other branch')
        launched = []
        with patch('task_build.prepare', side_effect=AssertionError('must reuse runtime')):
            task_build.prepare_task(self.repository, self.repository, on_ready=launched.append)
        self.assertEqual(launched, [task_build.binary(first)])
        (self.root / 'overlay/native/test.cc').write_text('revision')
        second = self.prepare()
        self.assertNotEqual(first, second)
        self.assertTrue(valid_snapshot(first))
        self.assertTrue(valid_snapshot(second))

    def other_worktree(self):
        worktree = self.repository / 'other-task'
        shutil.copytree(self.root, worktree / 'packages/browser')
        return worktree

    def test_identical_tasks_share_runtime_but_keep_profiles_and_ui_separate(self):
        first = self.prepare()
        other = self.other_worktree()
        (other / 'packages/browser/overlay/chrome/browser/resources/webui_browser/hydra/shell.ts').write_text('task UI')
        launched = []
        with patch('task_build.prepare', side_effect=AssertionError('must reuse runtime')), patch(
                'task_build.sign', side_effect=AssertionError('must not sign')):
            task_build.prepare_task(self.repository, other, on_ready=launched.append)
        directory, second = task_build.location(self.repository, other)
        self.assertEqual(first, second)
        self.assertEqual(launched, [task_build.binary(first)])
        self.assertEqual(json.loads((directory / 'current.json').read_text())['build'], str(first))
        one = task_build.launch_command(self.repository, launched[0])
        two = task_build.launch_command(other, launched[0])
        self.assertEqual(one[0], two[0])
        for prefix in ('--user-data-dir=', '--hydra-ui-dir='):
            self.assertNotEqual(next(a for a in one if a.startswith(prefix)), next(a for a in two if a.startswith(prefix)))

    def test_concurrent_identical_tasks_publish_once(self):
        other = self.other_worktree()
        launched, errors = [], []
        barrier = threading.Barrier(2)
        def run(worktree):
            try:
                barrier.wait()
                task_build.prepare_task(self.repository, worktree, on_ready=launched.append)
            except BaseException as error:
                errors.append(error)
        with patch('task_build.prepare', side_effect=self.builder) as prepare, patch('task_build.sign') as sign, patch(
                'task_build_clone.subprocess.check_output', return_value='Hydra.app/\nlibchrome_dll.dylib\n'):
            threads = [threading.Thread(target=run, args=(worktree,)) for worktree in (self.repository, other)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(5)
            self.assertFalse(any(t.is_alive() for t in threads))
        self.assertEqual(errors, [])
        self.assertEqual(len(launched), 2)
        self.assertEqual(launched[0], launched[1])
        prepare.assert_called_once()
        sign.assert_called_once()

    def test_signer_change_creates_another_runtime(self):
        first = self.prepare()
        (self.local / 'signing.json').write_text(json.dumps({'identity': 'A' * 40}))
        second = self.prepare()
        self.assertNotEqual(first, second)
        self.assertTrue(valid_snapshot(first))

    def test_signing_failure_and_interruption_never_publish(self):
        with patch('task_build.sign', side_effect=RuntimeError('sign failed')), patch(
                'task_build.prepare', side_effect=self.builder), patch(
                'task_build_clone.subprocess.check_output', return_value='Hydra.app/\nlibchrome_dll.dylib\n'):
            with self.assertRaisesRegex(RuntimeError, 'sign failed'):
                task_build.prepare_task(self.repository, self.repository)
        directory, build = task_build.location(self.repository, self.repository)
        self.assertFalse(valid_snapshot(build))
        self.assertFalse((directory / 'current.json').exists())
        self.prepare()
        self.assertTrue(valid_snapshot(build))

    def test_signing_runs_after_shared_lock_release(self):
        with patch('task_build.prepare', side_effect=self.builder), patch(
                'task_build.sign', side_effect=lambda *args: self.assert_shared_lock_available()), patch(
                'task_build_clone.subprocess.check_output', return_value='Hydra.app/\nlibchrome_dll.dylib\n'):
            task_build.prepare_task(self.repository, self.repository)
        self.assertTrue(valid_snapshot(task_build.location(self.repository, self.repository)[1]))

    def test_preview_does_not_publish_or_launch(self):
        launched = []
        build = self.prepare(preview=True, on_ready=launched.append)
        self.assertFalse(build.exists())
        self.assertEqual(launched, [])

    def test_changed_snapshot_is_not_overwritten(self):
        build = self.prepare()
        task_build.binary(build).write_text('damaged')
        with self.assertRaisesRegex(RuntimeError, 'modified'):
            self.prepare()
        self.assertEqual(task_build.binary(build).read_text(), 'damaged')

    def test_shared_lock_waits_and_is_released_before_launch(self):
        entered, finished = threading.Event(), threading.Event()
        errors = []
        def run():
            try:
                entered.set()
                self.prepare(on_ready=lambda path: self.assert_shared_lock_available())
            except BaseException as error:
                errors.append(error)
            finally:
                finished.set()
        with build_lock(self.local):
            worker = threading.Thread(target=run)
            worker.start()
            self.assertTrue(entered.wait(2))
            self.assertFalse(finished.wait(0.2))
        worker.join(5)
        self.assertTrue(finished.is_set())
        self.assertEqual(errors, [])

    def test_cancelling_queued_action_does_not_release_existing_build(self):
        import fcntl
        with build_lock(self.local):
            child = subprocess.Popen([sys.executable, str(Path(task_build.__file__)),
                '--repository', str(self.repository), '--worktree', str(self.repository), '--estimate'],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                with self.assertRaises(subprocess.TimeoutExpired):
                    child.communicate(timeout=0.4)
                child.terminate()
                output, error = child.communicate(timeout=5)
                self.assertIn('waiting for it', output)
                self.assertEqual(child.returncode, 130, error)
                with (self.local / 'shared-build/lock').open() as handle:
                    with self.assertRaises(BlockingIOError):
                        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                if child.poll() is None:
                    child.kill()
                    child.communicate()

    def assert_shared_lock_available(self):
        import fcntl
        with (self.local / 'shared-build/lock').open() as handle:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(handle, fcntl.LOCK_UN)

    def test_snapshot_copies_symlink_dependencies_and_rejects_external_links(self):
        out = self.src / 'out/Hydra'
        (out / 'resource').write_text('data')
        (out / 'Hydra.app/resource').symlink_to(out / 'resource')
        dest = self.repository / 'snapshot'
        with patch('task_build_clone.subprocess.check_output', return_value='Hydra.app/\n'):
            snapshot(self.repository, dest)
        link = dest / '.local/chromium/src/out/Hydra/Hydra.app/resource'
        self.assertEqual(link.read_text(), 'data')
        self.assertTrue(link.resolve().is_relative_to(dest.resolve()))
        (out / 'Hydra.app/external').symlink_to('/etc/hosts')
        with patch('task_build_clone.subprocess.check_output', return_value='Hydra.app/\n'):
            with self.assertRaisesRegex(RuntimeError, 'escapes'):
                snapshot(self.repository, self.repository / 'unsafe')


class TaskLaunchTest(unittest.TestCase):
    def test_browser_output_goes_to_log_not_action_pipes(self):
        # Daemonized helpers (crashpad) inherit the browser's stdio; it must not be Factory's pipe.
        with tempfile.TemporaryDirectory() as directory:
            worktree = Path(directory)
            browser = worktree / 'browser'
            browser.write_text('#!/bin/sh\necho browser says hi\n')
            browser.chmod(0o755)
            argv = ['task_build.py', '--repository', directory, '--worktree', directory, '--launch']
            with patch.object(sys, 'argv', argv), patch('task_build.processes', return_value=[]), \
                    patch('task_build.prepare_task', side_effect=lambda *a, on_ready, **k: on_ready(browser)), \
                    patch('task_build.subprocess.Popen', wraps=subprocess.Popen) as spawn:
                self.assertEqual(task_build.main(), 0)
            options = spawn.call_args.kwargs
            self.assertIs(options['stdin'], subprocess.DEVNULL)
            self.assertIs(options['stderr'], subprocess.STDOUT)
            self.assertNotIn(options['stdout'], (None, sys.stdout))
            self.assertEqual((worktree / '.local/factory-app.log').read_text(), 'browser says hi\n')


if __name__ == '__main__':
    unittest.main()

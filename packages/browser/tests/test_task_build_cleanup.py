"""Factory cleanup removes finished tasks' pointers and prunes unused runtimes, keeping recent ones."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import task_build_cleanup as cleanup
from shared_build_state import build_lock
from task_build import task_key


class TaskBuildCleanupTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.repository = Path(self.temp.name).resolve()
        self.builds = self.repository / '.local/task-runtimes/builds'

    def tearDown(self):
        self.temp.cleanup()

    def runtime(self, name, age):
        build = self.builds / name
        (build / '.local').mkdir(parents=True)
        receipt = build / '.local/snapshot.json'
        receipt.write_text('{}')
        os.utime(receipt, (1_000_000 - age, 1_000_000 - age))
        return build

    def pointer(self, worktree, build):
        directory = self.repository / '.local/task-builds' / task_key(Path(worktree))
        directory.mkdir(parents=True)
        (directory / 'current.json').write_text(json.dumps({'build': str(build)}))
        return directory

    def test_removes_only_cleaned_task_pointers(self):
        build = self.runtime('a', 0)
        gone, kept = self.pointer('/tasks/gone', build), self.pointer('/tasks/kept', build)
        removed = cleanup.remove_pointers(self.repository, ['/tasks/gone', '/tasks/missing'])
        self.assertEqual(removed, [gone])
        self.assertFalse(gone.exists())
        self.assertTrue(kept.exists())

    def test_keeps_newest_referenced_and_running_runtimes(self):
        runtimes = [self.runtime(f'r{age}', age) for age in range(8)]
        self.pointer('/tasks/old', runtimes[7])
        running = lambda: [f'{runtimes[6]}/.local/chromium/src/out/Hydra/Hydra.app/Contents/MacOS/Hydra --flag']
        removed = cleanup.prune_runtimes(self.repository, 4, running)
        self.assertEqual(sorted(removed), sorted([runtimes[4], runtimes[5]]))
        for build in runtimes[:4] + runtimes[6:]:
            self.assertTrue(build.exists(), build)

    def test_skips_runtime_locked_by_a_build(self):
        runtimes = [self.runtime(f'r{age}', age) for age in range(2)]
        with build_lock(self.builds.parent / 'locks' / runtimes[1].name):
            self.assertEqual(cleanup.prune_runtimes(self.repository, 1, lambda: []), [])
        self.assertEqual(cleanup.prune_runtimes(self.repository, 1, lambda: []), [runtimes[1]])


if __name__ == '__main__':
    unittest.main()

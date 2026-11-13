"""Shared build reuse, conservative planning, and real patch-switching regressions."""
import json
import os
import threading
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import patches
import shared_build
from shared_build_plan import estimate
from shared_build_state import (DEV_RESOURCES, atomic_json, checkout_identity, digest,
                                read_receipt, receipt_matches, source_identity, build_lock)
from shared_build_sync import synchronize


class SharedBuildTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.repository = Path(self.temp.name)
        self.root = self.repository / 'packages/browser'
        self.local = self.repository / '.local'
        self.src = self.local / 'chromium/src'
        self.src.mkdir(parents=True)
        subprocess.run(['git', 'init', '-q', self.src], check=True)
        for directory in ['overlay/native', 'patches', 'config']:
            (self.root / directory).mkdir(parents=True)
        (self.root / 'overlay/native/test.cc').write_text('native one')
        (self.root / 'config/args.gn').write_text('is_debug=false')
        (self.root / 'upstream.json').write_text('{"revision":"test"}')
        (self.root / 'patches/series').write_text('one.patch\n')
        self.patch_text = '--- a/file.cc\n+++ b/file.cc\n@@ -1 +1 @@\n-original\n+patched\n'
        (self.root / 'patches/one.patch').write_text(self.patch_text)
        (self.src / 'file.cc').write_text('original\n')
        for name in DEV_RESOURCES:
            p = self.root / 'overlay' / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text('old UI')
        patches.apply(self.root, self.src, self.local / 'applied.json')
        out = self.src / 'out/Hydra'
        for name in ['Hydra.app/Contents/MacOS/Hydra', 'libchrome_dll.dylib',
                     'obj/build/modules/system/module.pcm']:
            p = out / name; p.parent.mkdir(parents=True, exist_ok=True); p.write_text('binary')
        p = self.src / 'third_party/llvm-build/Release+Asserts/bin/clang++'
        p.parent.mkdir(parents=True); p.write_text('compiler')

    def sync(self, root=None):
        root = root or self.root
        return synchronize(self.repository, root, self.local, self.src, source_identity(root))

    def test_ui_changes_and_identical_worktrees_have_same_native_identity(self):
        before = source_identity(self.root)
        for name in DEV_RESOURCES:
            (self.root / 'overlay' / name).write_text('new UI')
        second = self.repository / 'task/packages/browser'
        shutil.copytree(self.root, second)
        self.assertEqual(before, source_identity(second))
        native = self.src / 'native/test.cc'
        mtime = native.stat().st_mtime_ns
        self.sync(second)
        self.assertEqual(native.stat().st_mtime_ns, mtime)
        (second / 'overlay/native/test.cc').write_text('native two')
        self.assertNotEqual(before, source_identity(second))
        self.sync(second)
        self.assertEqual(native.read_text(), 'native two')

    def test_patch_switches_use_cached_uncommitted_old_patch_and_preserve_other_files(self):
        self.sync()  # Cache applied patch before its source changes.
        (self.src / 'unrelated').write_text('preserve me')
        (self.root / 'patches/one.patch').write_text(self.patch_text.replace('+patched', '+updated'))
        applied, _ = self.sync()
        self.assertEqual((self.src / 'file.cc').read_text(), 'updated\n')
        self.assertEqual((self.src / 'unrelated').read_text(), 'preserve me')
        patches.verify_files(self.src, applied)

    def test_patch_switch_preserves_unchanged_source_timestamps(self):
        self.sync()
        existing = self.src / 'file.cc'
        before = existing.stat().st_mtime_ns
        (self.src / 'other.cc').write_text('old\n')
        (self.root / 'patches/two.patch').write_text('--- a/other.cc\n+++ b/other.cc\n@@ -1 +1 @@\n-old\n+new\n')
        (self.root / 'patches/series').write_text('one.patch\ntwo.patch\n')
        self.sync()
        self.assertEqual(existing.stat().st_mtime_ns, before)
        self.assertEqual((self.src / 'other.cc').read_text(), 'new\n')

    def test_conflicting_patch_restores_previous_native_sources(self):
        self.sync()
        (self.root / 'patches/one.patch').write_text(self.patch_text.replace('-original', '-missing'))
        with self.assertRaises(Exception):
            self.sync()
        self.assertEqual((self.src / 'file.cc').read_text(), 'patched\n')
        self.assertEqual(json.loads((self.local / 'applied.json').read_text())['patches']['one.patch'], digest(self.patch_text.encode()))

    def test_refuses_native_edits_and_unowned_collisions_before_mutation(self):
        (self.src / 'native/test.cc').write_text('user change')
        with self.assertRaisesRegex(RuntimeError, 'checkout file changed'):
            self.sync()
        (self.src / 'native/test.cc').write_text('native one')
        (self.root / 'overlay/native/new.cc').write_text('task')
        (self.src / 'native/new.cc').write_text('user')
        with self.assertRaisesRegex(RuntimeError, 'unowned'):
            self.sync()
        self.assertEqual((self.src / 'native/new.cc').read_text(), 'user')

    @patch('shared_build.running_browser', return_value=False)
    @patch('shared_build.require_compatible')
    def test_success_receipt_skips_next_build_across_restart_and_worktree(self, compatible, running):
        with patch('shared_build.execute', return_value='Build Succeeded: 0 steps') as execute:
            shared_build.prepare(self.repository, self.repository)
            self.assertEqual(execute.call_count, 2)
        second = self.repository / 'other'
        shutil.copytree(self.root, second / 'packages/browser')
        with patch('shared_build.execute', side_effect=AssertionError('must reuse')):
            shared_build.prepare(self.repository, second)
        (self.src / 'out/Hydra/libchrome_dll.dylib').write_text('different binary')
        with patch('shared_build.execute', return_value='Build Succeeded: 0 steps') as execute:
            shared_build.prepare(self.repository, second)
            self.assertEqual(execute.call_count, 2)

    @patch('shared_build.running_browser', return_value=False)
    @patch('shared_build.require_compatible')
    def test_failed_and_large_builds_never_record_success_or_launch(self, compatible, running):
        small = '../../clang++ -c test.cc -o test.o\nBuild Succeeded: 1 steps'
        with patch('shared_build.execute', side_effect=['GN generated', small, RuntimeError('compile failed')]):
            with self.assertRaisesRegex(RuntimeError, 'compile failed'):
                shared_build.prepare(self.repository, self.repository)
        self.assertIsNone(read_receipt(self.local))
        launched = []
        with patch('shared_build.execute', return_value='unknown\nBuild Succeeded: 100 steps') as execute:
            with self.assertRaisesRegex(RuntimeError, 'large or uncertain'):
                shared_build.prepare(self.repository, self.repository, on_ready=lambda: launched.append(True))
            self.assertEqual(execute.call_count, 3)
        self.assertFalse(launched)
        self.assertIsNone(read_receipt(self.local))
        with patch('shared_build.execute', side_effect=['GN generated', small, 'success']) as execute:
            shared_build.prepare(self.repository, self.repository, on_ready=lambda: launched.append(True))
            self.assertEqual(execute.call_count, 3)
        self.assertTrue(launched)
        self.assertIsNotNone(read_receipt(self.local))

    @patch('shared_build.running_browser', return_value=False)
    def test_real_build_command_and_persistent_reuse(self, running):
        subprocess.run(['git', 'add', 'file.cc'], cwd=self.src, check=True)
        subprocess.run(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.test',
                        'commit', '-qm', 'fixture'], cwd=self.src, check=True)
        revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=self.src, text=True).strip()
        (self.root / 'upstream.json').write_text(json.dumps({'revision': revision}))
        (self.src / 'out/Hydra/args.gn').write_bytes((self.root / 'config/args.gn').read_bytes())
        gn = self.src / 'buildtools/mac/gn'
        gn.parent.mkdir(parents=True)
        gn.write_text('#!/bin/sh\ntouch graph-generated\n')
        gn.chmod(0o755)
        tool = self.local / 'depot_tools/autoninja'
        tool.parent.mkdir()
        tool.write_text("#!/usr/bin/env python3\nimport sys,pathlib\n"
                        "assert pathlib.Path('graph-generated').exists(), 'GN must run before preview'\n"
                        "marker=pathlib.Path('built')\n"
                        "if '-n' in sys.argv:\n"
                        " print('Build Succeeded: 0 steps' if marker.exists() else '../../clang++ -c native/test.cc -o test.o\\nBuild Succeeded: 1 steps')\n"
                        "else:\n marker.write_text('done');print('Build Succeeded: 1 steps')\n")
        tool.chmod(0o755)
        shared_build.prepare(self.repository, self.repository)
        self.assertTrue((self.src / 'built').exists())
        self.assertIsNotNone(read_receipt(self.local))
        tool.unlink()  # A matching receipt must need neither a preview nor a build command.
        shared_build.prepare(self.repository, self.repository)

    @patch('shared_build.require_compatible')
    def test_legacy_receipt_and_regeneration_preview_cannot_launch(self, compatible):
        with patch('shared_build.execute', return_value='Build Succeeded: 0 steps'):
            shared_build.prepare(self.repository, self.repository)
        receipt = read_receipt(self.local)
        receipt.pop('version')
        atomic_json(self.local / 'shared-build/success.json', receipt)
        launched = []
        preview = ('../../buildtools/mac/gn --root=../.. -q --regeneration gen .\n'
                   'rebuild manifest finished\nBuild Succeeded: 0 steps')
        with patch('shared_build.execute', side_effect=['GN generated', preview, 'restored GN']) as execute:
            with self.assertRaisesRegex(RuntimeError, 'regeneration'):
                shared_build.prepare(self.repository, self.repository,
                                     on_ready=lambda: launched.append(True))
            self.assertEqual(execute.call_count, 3)
        self.assertFalse(launched)
        self.assertIsNone(read_receipt(self.local))

    @patch('shared_build.running_browser', return_value=True)
    @patch('shared_build.require_compatible')
    def test_does_not_rebuild_under_running_browser(self, compatible, running):
        with patch('shared_build.execute', return_value='../../clang++ -c a.cc -o a.o\nBuild Succeeded: 1 steps') as execute:
            with self.assertRaisesRegex(RuntimeError, 'running directly from the shared Chromium output'):
                shared_build.prepare(self.repository, self.repository)
            self.assertEqual(execute.call_count, 3)

    @patch('shared_build.require_compatible')
    def test_precompile_exits_restore_sources_timestamps_metadata_and_receipt(self, compatible):
        with patch('shared_build.execute', return_value='Build Succeeded: 0 steps'):
            shared_build.prepare(self.repository, self.repository)
        receipt = (self.local / 'shared-build/success.json').read_bytes()
        tracked = [self.src / 'file.cc', self.src / 'native/test.cc', self.local / 'applied.json']
        before = {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in tracked}
        candidate = self.repository / 'task'
        root = candidate / 'packages/browser'
        shutil.copytree(self.root, root)
        (root / 'patches/one.patch').write_text(self.patch_text.replace('+patched', '+candidate'))
        (root / 'overlay/native/test.cc').unlink()
        (root / 'overlay/native/added.cc').write_text('new input')
        large = 'unknown\nBuild Succeeded: 100 steps'
        for failure in ['rejected', 'preview', 'cancelled', 'gn_failed', 'running']:
            with self.subTest(failure=failure):
                def execute(command, cwd, log, timeout=None):
                    if 'rollback-gn' in str(log):
                        self.assertEqual((self.src / 'file.cc').read_text(), 'patched\n')
                        return 'restored GN'
                    self.assertEqual((self.src / 'file.cc').read_text(), 'candidate\n')
                    if 'shared-build-gn' in str(log):
                        if failure == 'gn_failed':
                            raise RuntimeError('GN failed')
                        return 'GN generated'
                    if failure == 'cancelled':
                        raise KeyboardInterrupt()
                    return '../../clang++ -c a.cc -o a.o\nBuild Succeeded: 1 steps' if failure == 'running' else large
                with patch('shared_build.execute', side_effect=execute), patch('shared_build.running_browser', return_value=True):
                    if failure == 'preview':
                        shared_build.prepare(self.repository, candidate, preview=True)
                    else:
                        with self.assertRaises(KeyboardInterrupt if failure == 'cancelled' else RuntimeError):
                            shared_build.prepare(self.repository, candidate)
                self.assertEqual({p: (p.read_bytes(), p.stat().st_mtime_ns) for p in tracked}, before)
                self.assertFalse((self.src / 'native/added.cc').exists())
                self.assertEqual((self.local / 'shared-build/success.json').read_bytes(), receipt)
                with patch('shared_build.execute', side_effect=AssertionError('must reuse original build')):
                    shared_build.prepare(self.repository, self.repository)

    @patch('shared_build.require_compatible')
    @patch('shared_build.running_browser', return_value=False)
    def test_started_compilation_keeps_candidate_and_invalidates_old_receipt(self, running, compatible):
        with patch('shared_build.execute', return_value='Build Succeeded: 0 steps'):
            shared_build.prepare(self.repository, self.repository)
        (self.root / 'overlay/native/test.cc').write_text('candidate')
        small = '../../clang++ -c a.cc -o a.o\nBuild Succeeded: 1 steps'
        with patch('shared_build.execute', side_effect=['GN generated', small, KeyboardInterrupt()]):
            with self.assertRaises(KeyboardInterrupt):
                shared_build.prepare(self.repository, self.repository)
        self.assertEqual((self.src / 'native/test.cc').read_text(), 'candidate')
        self.assertIsNone(read_receipt(self.local))


    @patch('shared_build.require_compatible')
    def test_rollback_failure_does_not_restore_success_receipt(self, compatible):
        with patch('shared_build.execute', return_value='Build Succeeded: 0 steps'):
            shared_build.prepare(self.repository, self.repository)
        (self.root / 'overlay/native/test.cc').write_text('candidate')
        with patch('shared_build.execute', side_effect=['GN generated',
                'unknown\nBuild Succeeded: 100 steps', RuntimeError('restore GN failed')]):
            with self.assertRaisesRegex(RuntimeError, 'restore GN failed'):
                shared_build.prepare(self.repository, self.repository)
        self.assertEqual((self.src / 'native/test.cc').read_text(), 'native one')
        self.assertIsNone(read_receipt(self.local))

    @patch('shared_build.require_compatible')
    def test_changed_outputs_prevent_restoring_receipt(self, compatible):
        with patch('shared_build.execute', return_value='Build Succeeded: 0 steps'):
            shared_build.prepare(self.repository, self.repository)
        (self.root / 'overlay/native/test.cc').write_text('candidate')
        def execute(*args, **kwargs):
            (self.src / 'out/Hydra/libchrome_dll.dylib').write_text('unexpected change')
            return 'unknown\nBuild Succeeded: 100 steps'
        with patch('shared_build.execute', side_effect=execute):
            with self.assertRaisesRegex(RuntimeError, 'large or uncertain'):
                shared_build.prepare(self.repository, self.repository)
        self.assertEqual((self.src / 'native/test.cc').read_text(), 'native one')
        self.assertIsNone(read_receipt(self.local))


class ProcessSafetyTest(unittest.TestCase):
    def test_build_timeout_stops_child(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            pidfile = root / 'pid'
            script = "import os,time,pathlib;pathlib.Path('pid').write_text(str(os.getpid()));time.sleep(60)"
            with self.assertRaisesRegex(RuntimeError, 'time budget'):
                shared_build.execute([sys.executable, '-c', script], root, root / 'log', timeout=.2)
            with self.assertRaises(ProcessLookupError):
                os.kill(int(pidfile.read_text()), 0)

    def test_shared_build_lock_serializes_requests(self):
        with tempfile.TemporaryDirectory() as directory:
            local = Path(directory)
            entered = threading.Event()
            def request():
                with build_lock(local):
                    entered.set()
            with build_lock(local):
                thread = threading.Thread(target=request)
                thread.start()
                self.assertFalse(entered.wait(.05))
            thread.join(timeout=2)
            self.assertTrue(entered.is_set())


class EstimateTest(unittest.TestCase):
    def test_manifest_check_without_regeneration_can_be_clean(self):
        self.assertEqual(estimate('rebuild manifest finished\nBuild Succeeded: 0 steps', {}, 180)['steps'], 0)

    def test_zero_steps_with_pending_commands_is_not_clean(self):
        with self.assertRaisesRegex(RuntimeError, 'pending commands'):
            estimate('../../clang++ -c x.cc -o x.o\nBuild Succeeded: 0 steps', {}, 180)

    def test_small_compile_and_history(self):
        plan = estimate('../../clang++ -c x.cc -o x.o\nBuild Succeeded: 1 steps', {'x.o': 30}, 180)
        self.assertTrue(plan['fast'])
        self.assertEqual(plan['seconds'], 90)

    def test_broad_and_unknown_plans_are_not_automatically_built(self):
        for text in ['../../clang++ -c x.h -o system.pcm\nBuild Succeeded: 1 steps',
                     '../../python generate_bindings.py\nBuild Succeeded: 1 steps',
                     'not-recognized-command\nBuild Succeeded: 1 steps']:
            self.assertFalse(estimate(text, {}, 180)['fast'])
        with self.assertRaisesRegex(RuntimeError, 'did not complete'):
            estimate('interrupted', {}, 180)


if __name__ == '__main__':
    unittest.main()

"""A release app must run, and reveal nothing, away from the machine that built it."""
import json
from pathlib import Path
import plistlib
import re
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import hydra
import release_package as release


class ReleasePackageTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.app = self.root / 'Hydra.app'
        for name in ('node', 'worker.mjs', 'npm/bin/npm-cli.js'):
            self.write(f'{release.AGENTS}/{name}', b'runtime')
        for name in ('Sparkle', 'Autoupdate', 'Updater.app/Contents/Info.plist'):
            self.write(f'{release.sparkle.FRAMEWORK}/{name}', b'updater')

    def write(self, name, data):
        path = self.app / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def problems(self, libraries=()):
        with patch.object(release, 'linked_libraries', return_value=list(libraries)):
            return release.problems(self.app, {b'/Users/builder'})

    def test_complete_app_has_no_problems(self):
        self.write('Contents/MacOS/Hydra', b'\xcf\xfa\xed\xfe code')
        (self.app / 'Contents/link').symlink_to('MacOS/Hydra')
        self.assertEqual(self.problems(['/usr/lib/libSystem.B.dylib', '@rpath/x.dylib']),
                         ['Contents/MacOS/Hydra: links to @rpath/x.dylib'])
        self.write('Contents/Frameworks/x.dylib', b'library')
        self.assertEqual(self.problems(['@rpath/x.dylib']), [])

    def test_missing_runtime_is_reported(self):
        (self.app / release.AGENTS / 'node').unlink()
        self.assertEqual(self.problems(), [release.AGENTS + '/node: missing'])

    def test_escaping_broken_and_absolute_symlinks_are_reported(self):
        (self.root / 'outside').write_text('x')
        for target in ('../../outside', 'nowhere', str(self.app / release.AGENTS / 'node')):
            with self.subTest(target=target):
                link = self.app / 'Contents/link'
                link.symlink_to(target)
                self.assertEqual(len(self.problems()), 1)
                link.unlink()

    def test_local_paths_libraries_and_development_code_are_reported(self):
        self.write('Contents/data.js', b'const repo = "/Users/builder/hydra"')
        self.write('Contents/MacOS/Hydra', b'\xcf\xfa\xed\xfe hydra-ui-dir')
        found = '\n'.join(self.problems(['/opt/homebrew/lib/libuv.dylib']))
        self.assertIn('data.js: contains the local path /Users/builder', found)
        self.assertIn('links to /opt/homebrew/lib/libuv.dylib', found)
        self.assertIn('contains development code (hydra-ui-dir)', found)

    def test_strings_across_read_boundaries_are_found(self):
        path = self.write('Contents/data', b'xxxxxneedlexx')
        for chunk in range(1, 9):
            self.assertEqual(release.contains(path, {b'needle', b'absent'}, chunk), {b'needle'})

    @unittest.skipUnless(sys.platform == 'darwin', 'needs otool')
    def test_libraries_are_read_from_names_with_parentheses(self):
        helper = self.write('Contents/MacOS/Hydra Helper (Renderer)', Path('/usr/bin/true').read_bytes())
        self.assertIn('/usr/lib/libSystem.B.dylib', release.linked_libraries(helper))

    def test_only_symbols_for_bundled_code_are_archived(self):
        self.write('Contents/MacOS/Hydra', b'\xcf\xfa\xed\xfe code')
        out, symbols = self.root / 'out', self.root / 'symbols'
        for name in ('Hydra.dSYM', 'mksnapshot.dSYM'):
            (out / name).mkdir(parents=True)
        symbols.mkdir()
        ids = {'Hydra': {'A'}, 'Hydra.dSYM': {'A'}, 'mksnapshot.dSYM': {'B'}}
        with patch.object(release, 'uuids', side_effect=lambda path: ids[path.name]), \
                patch.object(release, 'run') as run:
            release.copy_symbols(self.app, out, symbols)
            self.assertEqual([call.args[0][2].name for call in run.call_args_list], ['Hydra.dSYM'])
            ids['Hydra.dSYM'] = {'C'}
            with self.assertRaisesRegex(RuntimeError, 'No matching dSYM'):
                release.copy_symbols(self.app, out, symbols)

    def test_stamp_sets_identity_and_keeps_other_keys(self):
        path = self.write('Contents/Info.plist', plistlib.dumps(
            {'CFBundleShortVersionString': '160.0.1.0', 'CFBundleIdentifier': 'dev.hydra.Hydra'}))
        release.stamp(self.app, {'version': '1.2.3', 'build': '436', 'commit': 'abc'})
        self.assertEqual(plistlib.loads(path.read_bytes()), {
            'CFBundleShortVersionString': '1.2.3', 'CFBundleVersion': '436', 'HydraCommit': 'abc',
            'CrProductDirName': 'Hydra', 'CFBundleIdentifier': 'dev.hydra.Hydra',
            'SUFeedURL': 'https://github.com/samdesota/hydra/releases/latest/download/appcast.xml',
            'SUPublicEDKey': release.sparkle.public_key(), 'SUEnableAutomaticChecks': True})

    def test_framework_is_embedded_without_unused_parts(self):
        source = self.root / 'Sparkle.framework'
        for name in ('Sparkle', 'Autoupdate', 'Updater.app/Contents/Info.plist', 'Resources/Info.plist',
                     'Headers/x.h', 'PrivateHeaders/x.h', 'Modules/x', 'XPCServices/Installer.xpc/x'):
            path = source / 'Versions/B' / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('x')
        (source / 'Versions/Current').symlink_to('B')
        for path in (source / 'Versions/B').iterdir():
            (source / path.name).symlink_to(f'Versions/Current/{path.name}')
        release.sparkle.embed(self.app, source)
        target = self.app / release.sparkle.FRAMEWORK
        kept = ['Autoupdate', 'Resources', 'Sparkle', 'Updater.app']
        self.assertEqual(sorted(path.name for path in target.iterdir()), sorted([*kept, 'Versions']))
        self.assertEqual(sorted(path.name for path in (target / 'Versions/B').iterdir()), kept)
        self.assertEqual(self.problems(), [])
        (target / 'Versions/B/Autoupdate').unlink()
        self.assertIn(f'{release.sparkle.FRAMEWORK}/Autoupdate: missing', self.problems())

    def git(self, status='', shallow='false'):
        answers = {'status': status, 'rev-list': '436'}
        return patch.object(release, 'git', side_effect=lambda command, *args: shallow
                            if '--is-shallow-repository' in args else answers.get(command, 'a' * 40))

    def test_dirty_and_shallow_checkouts_are_refused(self):
        with self.git(status=' M file'):
            with self.assertRaisesRegex(RuntimeError, 'Commit your changes'):
                release.release_info()
            self.assertEqual(release.release_info(allow_dirty=True)['commit'], 'a' * 40 + '-dirty')
        with self.git(shallow='true'), self.assertRaisesRegex(RuntimeError, 'shallow'):
            release.release_info()
        with self.git():
            self.assertEqual(release.release_info()['build'], '436')

    def test_source_that_moves_during_the_build_is_refused(self):
        with self.git(), self.assertRaisesRegex(RuntimeError, 'moved from'):
            release.package(built={**release.release_info(), 'commit': 'b' * 40})

    def test_packaged_version_is_not_replaced_from_another_commit(self):
        record = self.root / 'release.json'
        release.publishable(self.root, {'version': '1.0.0', 'commit': 'new'})
        record.write_text(json.dumps({'commit': 'old-dirty'}))
        release.publishable(self.root, {'version': '1.0.0', 'commit': 'new'})
        record.write_text(json.dumps({'commit': 'old'}))
        release.publishable(self.root, {'version': '1.0.0', 'commit': 'old'})
        with self.assertRaisesRegex(RuntimeError, 'Raise the version'):
            release.publishable(self.root, {'version': '1.0.0', 'commit': 'new'})


class ReleaseBuildTest(unittest.TestCase):
    def args(self, name):
        return dict(re.findall(r'^(\w+) = (.+)$', (ROOT / 'config' / name).read_text(), re.M))

    def test_release_configuration_is_distributable(self):
        args = self.args('args.release.gn')
        self.assertEqual((args['is_official_build'], args['is_component_build']), ('true', 'false'))
        self.assertNotIn('hydra_dev_ui', args)
        self.assertNotEqual(args['symbol_level'], '0')
        for name in ('target_cpu', 'proprietary_codecs', 'ffmpeg_branding'):
            self.assertEqual(args[name], self.args('args.gn')[name])

    def test_release_build_uses_its_own_output_and_no_development_signing(self):
        with tempfile.TemporaryDirectory() as temp:
            local, out = Path(temp), Path(temp, 'out/Release')
            out.mkdir(parents=True)
            (out / 'args.gn').touch()
            with patch.object(hydra, 'RELEASE_OUT', out), patch.object(hydra, 'LOCAL', local), \
                    patch.object(hydra, 'run') as run, patch.object(hydra, 'package_ui'), \
                    patch.object(hydra, 'require_external_checkout'), patch.object(hydra, 'require_revision'), \
                    patch.object(hydra.patches, 'refresh_generated'), patch.object(hydra, 'signing') as signing, \
                    patch.object(hydra, 'release_package') as package:
                hydra.build(['chrome'], release=True)
            commands = [' '.join(map(str, call.args[0])) for call in run.call_args_list]
            self.assertEqual(len(commands), 2)
            self.assertTrue(all('-C out/Release ' in command for command in commands), commands)
            signing.sign_if_configured.assert_not_called()
            package.package.assert_called_once_with(False, package.release_info.return_value)


if __name__ == '__main__':
    unittest.main()

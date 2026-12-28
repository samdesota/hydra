"""A release resumes where it failed, and nothing is tagged before it is uploaded."""
import contextlib
import io
import json
from pathlib import Path
import plistlib
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import release
import release_sign as signer

COMMIT, OTHER = 'a' * 40, 'b' * 40
CONFIG = {'version': '1.2.3', 'repository': 'owner/repo', 'team_id': 'TEAM123456'}


class Quiet(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        silence = contextlib.redirect_stdout(io.StringIO())
        silence.__enter__()
        self.addCleanup(silence.__exit__, None, None, None)

    def replace(self, target, name, value):
        patcher = patch.object(target, name, value)
        self.addCleanup(patcher.stop)
        return patcher.start()

    def package(self, commit=COMMIT):
        directory = self.root / '1.2.3'
        (directory / release.APP / 'Contents').mkdir(parents=True)
        (directory / 'release.json').write_text(json.dumps(
            {'version': '1.2.3', 'build': '7', 'commit': commit, 'chromium': 'c'}))
        return directory


class PipelineTest(Quiet):
    def setUp(self):
        super().setUp()
        self.directory = self.package()
        self.log, self.broken = [], None

    def pipeline(self, valid=lambda name: True):
        """A fresh process: state comes from disk, and actions only log."""
        current = release.Release(self.directory, CONFIG)

        def step(name):
            def action():
                self.log.append(name)
                if name == self.broken:
                    raise RuntimeError(name)
                return {'result': name}
            return name, action, lambda saved: saved == {'result': name} and valid(name)
        names = [name for name, _, _ in current.steps()]
        current.steps = lambda: [step(name) for name in names]
        current.write_manifest = lambda: self.log.append('manifest')
        return current, names

    def test_failure_of_each_step_resumes_at_that_step(self):
        _, names = self.pipeline()
        for index, name in enumerate(names):
            with self.subTest(name=name):
                (self.directory / 'dist/state.json').unlink(missing_ok=True)
                self.log, self.broken = [], name
                with self.assertRaises(RuntimeError):
                    self.pipeline()[0].run()
                self.assertEqual(self.log, names[:index + 1])
                self.log, self.broken = [], None
                self.pipeline()[0].run()
                self.assertEqual(self.log, names[index:] + ['manifest'])

    def test_damaged_output_repeats_its_step_and_later_ones(self):
        current, names = self.pipeline()
        current.run()
        self.log = []
        self.pipeline(lambda name: name != 'zip')[0].run()
        self.assertEqual(self.log, names[names.index('zip'):] + ['manifest'])


class NotarizeTest(Quiet):
    def setUp(self):
        super().setUp()
        self.directory = self.package()
        self.status, self.commands = 'Accepted', []
        self.replace(signer, 'cdhash', lambda path: 'hash')
        self.replace(release, 'run', self.run_command)
        self.replace(release, 'output_json', self.answer)

    def run_command(self, command, **options):
        self.commands.append(command[2] if command[0] == 'xcrun' else command[0])
        if self.status is None and 'wait' in command:
            raise RuntimeError('connection lost')
        return self.root / 'log'

    def answer(self, command, label):
        self.commands.append(command[2])
        return {'id': 'submission-1'} if command[2] == 'submit' else {'status': self.status or 'In Progress'}

    def notarize(self):
        current = release.Release(self.directory, CONFIG)
        return current.notarize(current.dmg)

    def test_interrupted_wait_continues_the_same_submission(self):
        self.status = None
        with self.assertRaisesRegex(RuntimeError, 'still checking'):
            self.notarize()
        self.status = 'Accepted'
        self.assertEqual(self.notarize(), {'submission': 'submission-1'})
        self.assertEqual(self.commands.count('submit'), 1)
        self.assertEqual(self.commands[-3:], ['staple', 'validate', 'spctl'])

    def test_rejection_fetches_the_log_and_allows_a_new_submission(self):
        self.status = 'Invalid'
        with self.assertRaisesRegex(RuntimeError, 'did not notarize'):
            self.notarize()
        self.assertEqual(self.commands[-1], 'log')
        self.assertNotIn('staple', self.commands)
        self.status = 'Accepted'
        self.notarize()
        self.assertEqual(self.commands.count('submit'), 2)


class DiskImageTest(Quiet):
    def test_app_inside_the_image_is_verified_and_the_image_always_detached(self):
        current = release.Release(self.package(), CONFIG)
        commands = []
        self.replace(release, 'run', lambda command, **options: commands.append(command[1]))
        verify = self.replace(signer, 'verify', unittest.mock.Mock(side_effect=RuntimeError('detritus')))
        with self.assertRaisesRegex(RuntimeError, 'detritus'):
            current.verify_dmg_contents()
        self.assertEqual(verify.call_args.args[0].name, release.APP)
        self.assertEqual(commands, ['attach', 'detach'])


class ManifestTest(Quiet):
    def test_manifest_describes_the_artifacts_and_checks_the_app(self):
        current = release.Release(self.package(), CONFIG)
        (current.app / 'Contents').mkdir(parents=True)
        info = {'CFBundleShortVersionString': '1.2.3', 'CFBundleVersion': '7', 'HydraCommit': COMMIT,
                'LSMinimumSystemVersion': '13.0'}
        plist = current.app / 'Contents/Info.plist'
        plist.write_bytes(plistlib.dumps(info))
        current.dmg.write_bytes(b'dmg')
        current.zip.write_bytes(b'update')
        current.state['steps']['zip'] = {'signature': 'signed'}
        current.write_manifest()
        written = json.loads(current.manifest.read_text())
        self.assertEqual((written['version'], written['build'], written['commit'], written['minimum_macos']),
                         ('1.2.3', '7', COMMIT, '13.0'))
        self.assertEqual(written['dmg'], {'name': 'Hydra.dmg', 'size': 3,
                                          'sha256': release.sha256(current.dmg)})
        self.assertEqual((written['update']['size'], written['update']['sparkle_signature']), (6, 'signed'))
        plist.write_bytes(plistlib.dumps({**info, 'HydraCommit': OTHER}))
        with self.assertRaisesRegex(RuntimeError, 'HydraCommit'):
            current.write_manifest()


class UploadTest(Quiet):
    def setUp(self):
        super().setUp()
        self.current = release.Release(self.package(), CONFIG)
        self.paths = [self.current.dmg, self.current.zip, self.current.manifest]
        for path in self.paths:
            path.write_bytes(path.name.encode())
        self.remote, self.uploads, self.corrupt = None, [], False
        self.current.find_release = lambda: self.remote and json.loads(json.dumps(self.remote))
        self.replace(release, 'run', self.run_command)

    def asset(self, path):
        return {'name': path.name, 'state': 'uploaded',
                'digest': 'sha256:' + ('0' if self.corrupt else release.sha256(path))}

    def draft(self, *paths, **values):
        return {'draft': True, 'target_commitish': COMMIT, 'html_url': 'url',
                'assets': [self.asset(path) for path in paths], **values}

    def run_command(self, command, **options):
        if command[2] == 'create':
            self.assertIn('--draft', command)
            self.assertEqual(command[command.index('--target') + 1], COMMIT)
            self.remote = self.draft()
        elif command[2] == 'edit':
            self.remote['target_commitish'] = command[command.index('--target') + 1]
        elif command[2] == 'upload':
            sent = command[command.index('--clobber') + 1:]
            self.uploads.append([path.name for path in sent])
            kept = [item for item in self.remote['assets'] if item['name'] not in self.uploads[-1]]
            self.remote['assets'] = kept + [self.asset(path) for path in sent]

    def test_creates_a_draft_once_and_uploads_everything(self):
        self.current.upload()
        self.current.upload()
        self.assertEqual(self.uploads, [[path.name for path in self.paths]])

    def test_partial_draft_is_completed_and_retargeted(self):
        self.remote = self.draft(self.current.dmg, target_commitish=OTHER)
        self.current.upload()
        self.assertEqual(self.uploads, [[self.current.zip.name, self.current.manifest.name]])
        self.assertEqual(self.remote['target_commitish'], COMMIT)

    def test_published_release_and_corrupt_uploads_are_refused(self):
        self.remote = self.draft(draft=False)
        with self.assertRaisesRegex(RuntimeError, 'already published'):
            self.current.upload()
        self.assertEqual(self.uploads, [])
        self.remote, self.corrupt = None, True
        with self.assertRaisesRegex(RuntimeError, 'differ'):
            self.current.upload()


class ReleaseTest(Quiet):
    def setUp(self):
        super().setUp()
        self.log, self.head, self.remote_tag = [], COMMIT, None
        self.replace(release, 'RELEASES', self.root)
        self.replace(release, 'settings', lambda: CONFIG)
        self.replace(release, 'git', lambda *args: self.head)
        self.replace(release, 'tag_commit', lambda tag, remote=False: self.remote_tag)
        self.replace(release, 'preflight', lambda tag, commit, config: self.log.append('preflight ' + commit[0]))
        for name in ('run', 'upload', 'push_tag'):
            self.replace(release.Release, name, lambda current, name=name: self.step(name))
        self.broken = None

    def step(self, name):
        self.log.append(name)
        if name == self.broken:
            raise RuntimeError(name)

    def build(self):
        self.log.append('build')
        self.package(self.head)

    def test_tag_follows_a_successful_upload(self):
        self.broken = 'upload'
        with self.assertRaises(RuntimeError):
            release.release('1.2.3', self.build)
        self.assertEqual(self.log, ['preflight a', 'build', 'run', 'upload'])
        # main moves on; the retry still releases, and tags, the packaged commit.
        self.log, self.broken, self.head = [], None, OTHER
        release.release('1.2.3', self.build)
        self.assertEqual(self.log, ['preflight a', 'run', 'upload', 'push_tag'])

    def test_draft_only_stops_before_the_tag(self):
        release.release('1.2.3', self.build, draft_only=True)
        self.assertEqual(self.log[-1], 'upload')

    def test_wrong_version_old_package_and_finished_release(self):
        with self.assertRaisesRegex(RuntimeError, 'says 1.2.3'):
            release.release('9.9.9', self.build)
        self.package(OTHER)
        with self.assertRaisesRegex(RuntimeError, 'was packaged from'):
            release.release('1.2.3', self.build)
        self.remote_tag = self.head = OTHER
        release.release('1.2.3', self.build)
        self.assertEqual(self.log, [])

    def test_dirty_test_package_is_rebuilt(self):
        directory = self.package(COMMIT + '-dirty')
        self.assertIsNone(release.packaged_commit(directory))


class PreflightTest(Quiet):
    def test_all_missing_prerequisites_are_reported_together(self):
        def fail(*args, **options):
            raise RuntimeError('absent')
        for name in ('check_source', 'check_identity', 'check_sparkle', 'check_tools', 'check_github', 'run'):
            self.replace(release, name, fail)
        with self.assertRaises(RuntimeError) as raised:
            release.preflight('v1.2.3', COMMIT, CONFIG)
        self.assertEqual(str(raised.exception).count('absent'), 6)

    def test_keychain_key_must_be_the_one_installed_copies_trust(self):
        sparkle = release.sparkle
        self.replace(sparkle, 'tool', lambda name: name)
        self.replace(sparkle, 'public_key', lambda: 'shipped')
        with patch.object(sparkle.subprocess, 'run') as found:
            found.return_value.returncode, found.return_value.stdout = 0, 'shipped\n'
            sparkle.check_key()
            found.return_value.stdout = 'other\n'
            with self.assertRaisesRegex(RuntimeError, 'is not sparkle_public_key'):
                sparkle.check_key()
            found.return_value.returncode = 1
            with self.assertRaisesRegex(RuntimeError, 'import your backup'):
                sparkle.check_key()

    def test_source_must_be_clean_main_pushed_and_untagged(self):
        answers = {'branch': 'main', 'status': '', 'fetch': ''}
        self.replace(release, 'git', lambda command, *args: answers[command])
        tags = {}
        self.replace(release, 'tag_commit', lambda tag, remote=False: tags.get(remote))
        pushed = self.replace(release, 'on_origin_main', unittest.mock.Mock(return_value=True))
        release.check_source('v1.2.3', COMMIT)
        tags[False] = COMMIT  # created by an earlier attempt whose push failed
        release.check_source('v1.2.3', COMMIT)
        for change, message in ((lambda: tags.update({True: OTHER}), 'already exists on origin'),
                                (lambda: setattr(pushed, 'return_value', False), 'push it first'),
                                (lambda: answers.update(status=' M x'), 'Commit or remove'),
                                (lambda: answers.update(branch='topic'), 'main branch')):
            change()
            with self.assertRaisesRegex(RuntimeError, message):
                release.check_source('v1.2.3', COMMIT)


class SigningTest(Quiet):
    def test_identity_is_chosen_by_team(self):
        one, two, other = 'A' * 40, 'B' * 40, 'C' * 40
        line = '  1) {} "Developer ID Application: Someone ({})"\n'
        listed = (line.format(one, 'TEAM123456') * 2 + line.format(other, 'OTHER12345') +
                  f'  3) {two} "Apple Development: Someone (TEAM123456)"\n')
        with patch.object(signer.subprocess, 'check_output', side_effect=lambda *args, **options: listed):
            self.assertEqual(signer.find_identity('TEAM123456'), one)
            with self.assertRaisesRegex(RuntimeError, 'No Developer ID'):
                signer.find_identity('MISSING123')
            listed += line.format(two, 'TEAM123456')
            with self.assertRaisesRegex(RuntimeError, 'Several'):
                signer.find_identity('TEAM123456')
            self.assertEqual(signer.find_identity('TEAM123456', two), two)

    def test_only_vendor_identifiers_are_kept(self):
        tool = self.root / 'esbuild'
        tool.touch()
        for team, expected in (('TeamIdentifier=ABC', ['--preserve-metadata=identifier']),
                               ('TeamIdentifier=not set', ['--identifier', 'dev.hydra.Hydra.esbuild'])):
            with patch.object(signer.subprocess, 'run') as shown:
                shown.return_value.stderr = 'Identifier=a.out\n' + team + '\n'
                self.assertEqual(signer.identifier_options(tool), expected)
        self.assertEqual(signer.identifier_options(self.root), [])

    def test_entitlements_by_target(self):
        chromium = self.root / 'chromium'
        chromium.mkdir()
        for name in ('app', 'helper-renderer', 'helper-gpu'):
            (chromium / f'{name}-entitlements.plist').write_bytes(plistlib.dumps({name: True}))
        self.replace(signer, 'CHROMIUM_ENTITLEMENTS', chromium)
        vendor = {'com.apple.security.cs.allow-jit': True, signer.DEBUG_ENTITLEMENT: True}
        self.replace(signer, 'current_entitlements', lambda path: dict(vendor))
        app = self.root / 'Hydra.app'
        helpers = app / 'Contents/Helpers'
        jit = {'com.apple.security.cs.allow-jit': True}
        for target, expected in ((app, {'app': True}),
                                 (helpers / 'Hydra Helper (Renderer).app', {'helper-renderer': True}),
                                 (helpers / 'Hydra Helper (Aperitif GPU).app', {'helper-gpu': True}),
                                 (helpers / 'Hydra Helper (Alerts).app', jit),
                                 (app / signer.AGENTS / 'node', {
                                     **jit, 'com.apple.security.cs.disable-library-validation': True}),
                                 (app / signer.sparkle.FRAMEWORK / 'Versions/B/Autoupdate', {}),
                                 (app / signer.AGENTS / 'node_modules/claude', jit)):
            with self.subTest(target=target.name):
                self.assertEqual(signer.entitlements(target, app), expected)
        vendor['com.apple.application-identifier'] = 'x'
        self.assertEqual(signer.entitlements(app / signer.sparkle.FRAMEWORK / 'Versions/B/Autoupdate', app), {})
        with self.assertRaisesRegex(RuntimeError, 'cannot grant'):
            signer.entitlements(app / 'tool', app)


if __name__ == '__main__':
    unittest.main()

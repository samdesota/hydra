"""A pushed tag publishes only the draft that was built, signed and uploaded for it."""
import base64
import contextlib
import copy
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ElementTree

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import publish_release as publisher

COMMIT, OTHER = 'a' * 40, 'b' * 40
SPARKLE = '{http://www.andymatuschak.org/xml-namespaces/sparkle}'


def described(name, data):
    return {'name': name, 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}


class FakeGitHub:
    """Releases kept in memory: tag -> {'info': API fields, 'files': {name: bytes}}."""
    repository = 'owner/repo'

    def __init__(self):
        self.stored, self.actions = {}, []

    def add(self, version, build, draft=False, commit=COMMIT, notes='Notes', **info):
        files = {'Hydra.dmg': b'dmg' + version.encode(), f'Hydra-{version}.zip': b'zip' + version.encode()}
        manifest = {'version': version, 'build': str(build), 'commit': commit, 'minimum_macos': '13.0',
                    'architecture': 'arm64', 'dmg': described('Hydra.dmg', files['Hydra.dmg']),
                    'update': {**described(f'Hydra-{version}.zip', files[f'Hydra-{version}.zip']),
                               'sparkle_signature': f'signature{version}=='}}
        files['release.json'] = json.dumps(manifest).encode()
        self.stored['v' + version] = {'files': files, 'info': {
            'tag_name': 'v' + version, 'draft': draft, 'prerelease': False, 'body': notes,
            'published_at': None if draft else '2026-12-01T10:00:00Z', **info}}

    def change(self, tag, **fields):
        files = self.stored[tag]['files']
        files['release.json'] = json.dumps({**json.loads(files['release.json']), **fields}).encode()

    def releases(self):
        return [{**copy.deepcopy(value['info']), 'assets': list(value['files'])} for value in self.stored.values()]

    def download(self, tag, names, directory):
        directory.mkdir(parents=True, exist_ok=True)
        for name in names:
            if name not in self.stored[tag]['files']:
                raise RuntimeError(f'no asset {name}')
            (directory / name).write_bytes(self.stored[tag]['files'][name])

    def upload(self, tag, path):
        self.actions.append(('upload', tag, path.name))
        self.feed = path.read_text()

    def publish(self, tag):
        self.actions.append(('publish', tag))


class PublishTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        silence = contextlib.redirect_stdout(io.StringIO())
        silence.__enter__()
        self.addCleanup(silence.__exit__, None, None, None)
        signature = patch.object(publisher, 'check_signature')
        self.signature = signature.start()
        self.addCleanup(signature.stop)
        self.github = FakeGitHub()
        self.github.add('1.0.0', 9)
        self.github.add('1.1.0', 10)
        self.github.add('1.2.0', 11, draft=True, notes='## New\n\n* a < b ]]> c')

    def publish(self, tag='v1.2.0', commit=COMMIT):
        publisher.publish(self.github, tag, commit, 'key', self.root)

    def refused(self, message, **options):
        with self.assertRaisesRegex(RuntimeError, message):
            self.publish(**options)
        self.assertEqual(self.github.actions, [])

    def test_feed_is_attached_before_the_release_is_public(self):
        self.publish()
        self.assertEqual(self.github.actions, [('upload', 'v1.2.0', 'appcast.xml'), ('publish', 'v1.2.0')])
        self.assertEqual(self.signature.call_args.args[1:], ('signature1.2.0==', 'key'))

    def test_feed_lists_every_release_newest_first(self):
        self.github.add('0.9.0', 8, prerelease=True)
        self.github.add('0.8.0', 7)
        del self.github.stored['v0.8.0']['files']['release.json']
        self.publish()
        items = ElementTree.fromstring(self.github.feed).findall('channel/item')
        self.assertEqual([item.findtext(SPARKLE + 'version') for item in items], ['11', '10', '9'])
        newest, enclosure = items[0], items[0].find('enclosure')
        self.assertEqual(newest.findtext('description'), '## New\n\n* a < b ]]> c')
        self.assertEqual(newest.findtext(SPARKLE + 'shortVersionString'), '1.2.0')
        self.assertEqual(newest.findtext(SPARKLE + 'minimumSystemVersion'), '13.0')
        self.assertEqual(enclosure.attrib, {
            'url': 'https://github.com/owner/repo/releases/download/v1.2.0/Hydra-1.2.0.zip',
            'length': '8', 'type': 'application/octet-stream', SPARKLE + 'edSignature': 'signature1.2.0=='})
        self.assertEqual(items[1].findtext('pubDate'), 'Tue, 01 Dec 2026 10:00:00 +0000')

    def test_missing_or_published_draft_is_refused(self):
        self.refused('found 0', tag='v9.9.9')
        self.refused('already published', tag='v1.1.0')

    def test_wrong_commit_or_version_is_refused(self):
        self.refused('is for commit', commit=OTHER)
        self.github.change('v1.2.0', version='1.2.1')
        self.refused('is for version 1.2.1')

    def test_damaged_assets_are_refused(self):
        files = self.github.stored['v1.2.0']['files']
        for name in ('Hydra.dmg', 'Hydra-1.2.0.zip'):
            for data, message in ((b'?' * len(files[name]), 'does not match its SHA-256'), (b'short', 'bytes, not')):
                with self.subTest(name=name, message=message), patch.dict(files, {name: data}):
                    self.refused(message)
        with patch.dict(files):
            del files['Hydra.dmg']
            self.refused('no asset Hydra.dmg')
        del files['release.json']
        self.refused('has no release.json')

    def test_bad_signature_is_refused(self):
        self.signature.side_effect = RuntimeError('not signed')
        self.refused('not signed')

    def test_build_number_must_grow(self):
        self.github.add('1.1.5', 11)
        self.refused('not newer than 1.1.5')


def openssl_with_ed25519():
    openssl = shutil.which('openssl')
    if not openssl:
        return False
    return subprocess.run([openssl, 'genpkey', '-algorithm', 'ed25519'], capture_output=True).returncode == 0


class SignatureTest(unittest.TestCase):
    @unittest.skipUnless(openssl_with_ed25519(), 'needs OpenSSL 3')
    def test_only_the_signed_file_and_key_pass(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)

            def openssl(*args):
                return subprocess.run(['openssl', *map(str, args)], check=True, capture_output=True).stdout
            keys = []
            for name in ('one', 'two'):
                openssl('genpkey', '-algorithm', 'ed25519', '-out', root / name)
                der = openssl('pkey', '-in', root / name, '-pubout', '-outform', 'DER')
                keys.append(base64.b64encode(der[-32:]).decode())
            path = root / 'Hydra.zip'
            path.write_bytes(b'update')
            openssl('pkeyutl', '-sign', '-inkey', root / 'one', '-rawin', '-in', path, '-out', root / 'signature')
            signature = base64.b64encode((root / 'signature').read_bytes()).decode()
            publisher.check_signature(path, signature, keys[0])
            with self.assertRaisesRegex(RuntimeError, 'not signed by'):
                publisher.check_signature(path, signature, keys[1])
            path.write_bytes(b'altered')
            with self.assertRaisesRegex(RuntimeError, 'not signed by'):
                publisher.check_signature(path, signature, keys[0])


if __name__ == '__main__':
    unittest.main()

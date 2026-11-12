"""Reuse only matching signed artifacts; never share writable inodes or cache failures."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import subprocess
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from signed_library_cache import cached_library


@unittest.skipUnless(sys.platform == 'darwin', 'Runtime clones require macOS/APFS')
class SignedLibraryCacheTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def library(self, generation, contents=b'original'):
        file = self.root / generation / 'libexample.dylib'
        file.parent.mkdir()
        file.write_bytes(contents)
        return file

    def sign(self, target):
        target.write_bytes(target.read_bytes() + b'-signed')

    def test_unchanged_input_reuses_signature_and_owns_an_independent_file(self):
        first = self.library('one')
        self.assertFalse(cached_library(self.root, first, 'identity', lambda: self.sign(first)))
        second = self.library('two')
        sign = Mock(side_effect=AssertionError('must reuse signature'))
        self.assertTrue(cached_library(self.root, second, 'identity', sign))
        sign.assert_not_called()
        self.assertEqual(second.read_bytes(), b'original-signed')
        cache = next((self.root / '.local/signed-library-cache/entries').glob('*/libexample.dylib'))
        self.assertEqual(len({first.stat().st_ino, second.stat().st_ino, cache.stat().st_ino}), 3)
        second.write_bytes(b'changed later')
        self.assertEqual(first.read_bytes(), b'original-signed')
        self.assertEqual(cache.read_bytes(), b'original-signed')

    def test_changed_bytes_or_identity_require_signing(self):
        for generation, contents, signer in [('one', b'original', 'a'), ('two', b'changed', 'a'), ('three', b'original', 'b')]:
            target = self.library(generation, contents)
            sign = Mock(side_effect=lambda: self.sign(target))
            self.assertFalse(cached_library(self.root, target, signer, sign))
            sign.assert_called_once()

    def test_concurrent_generations_sign_an_identical_library_once(self):
        files = [self.library('one'), self.library('two')]
        signed = []
        def prepare(target):
            def sign():
                signed.append(target)
                self.sign(target)
            return cached_library(self.root, target, 'identity', sign)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(prepare, files))
        self.assertEqual(sorted(results), [False, True])
        self.assertEqual(len(signed), 1)
        self.assertEqual([file.read_bytes() for file in files], [b'original-signed'] * 2)

    def test_source_metadata_change_is_not_lost_on_cache_reuse(self):
        first = self.library('one')
        cached_library(self.root, first, 'identity', lambda: self.sign(first))
        second = self.library('two')
        second.chmod(0o700)
        subprocess.run(['xattr', '-w', 'test.hydra', 'new metadata', str(second)], check=True)
        sign = Mock(side_effect=lambda: self.sign(second))
        self.assertFalse(cached_library(self.root, second, 'identity', sign))
        sign.assert_called_once()
        self.assertEqual(second.stat().st_mode & 0o777, 0o700)
        self.assertEqual(subprocess.check_output(['xattr', '-p', 'test.hydra', str(second)], text=True).strip(), 'new metadata')

    def test_failed_signing_does_not_publish(self):
        for error in (RuntimeError('failed'), KeyboardInterrupt()):
            target = self.library(type(error).__name__)
            with self.assertRaises(type(error)):
                cached_library(self.root, target, 'identity', Mock(side_effect=error))
        self.assertFalse((self.root / '.local/signed-library-cache/entries').exists())

    def test_corrupted_cache_is_rebuilt_from_the_private_input(self):
        first = self.library('one')
        cached_library(self.root, first, 'identity', lambda: self.sign(first))
        cache = next((self.root / '.local/signed-library-cache/entries').glob('*/libexample.dylib'))
        cache.write_bytes(b'tampered')
        second = self.library('two')
        sign = Mock(side_effect=lambda: self.sign(second))
        self.assertFalse(cached_library(self.root, second, 'identity', sign))
        sign.assert_called_once()
        self.assertEqual(second.read_bytes(), b'original-signed')

    def test_symlink_is_never_signed_or_cached(self):
        first = self.library('one')
        link = self.root / 'link.dylib'
        link.symlink_to(first)
        sign = Mock()
        with self.assertRaisesRegex(RuntimeError, 'non-regular'):
            cached_library(self.root, link, 'identity', sign)
        sign.assert_not_called()

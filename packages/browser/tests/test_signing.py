import plistlib
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import signing


class SigningOrderTest(unittest.TestCase):
    def test_nested_code_is_signed_before_outer_bundles_without_double_signing_main(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory) / 'Browser.app'
            helper = app / 'Contents/Frameworks/Helper.app'
            for bundle in (app, helper):
                (bundle / 'Contents/MacOS').mkdir(parents=True)
                (bundle / 'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleExecutable': 'binary'}))
                (bundle / 'Contents/MacOS/binary').write_bytes(b'\xcf\xfa\xed\xfe' + b'fake')
            library = helper / 'Contents/library.dylib'
            library.write_bytes(b'\xcf\xfa\xed\xfe' + b'fake')
            (app / 'Contents/alias').symlink_to(helper, target_is_directory=True)
            self.assertEqual(signing.signing_targets(app), [library, helper, app])

    def test_rejects_names_and_shell_text_as_identity(self):
        for identity in ('Someone', '../identity', 'a; command', ''):
            with self.assertRaises(RuntimeError):
                signing.configure_identity(identity)

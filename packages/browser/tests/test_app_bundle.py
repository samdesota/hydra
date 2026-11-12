"""Tools find whichever app bundle the checked-out sources built."""
import os
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from common import built_app


class BuiltAppTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.out = Path(self.temp.name)

    def build(self, executable, mtime):
        path = self.out / executable
        path.parent.mkdir(parents=True)
        path.write_text('binary')
        os.utime(path, ns=(mtime, mtime))
        return path

    def test_defaults_to_hydra_when_nothing_is_built(self):
        self.assertEqual(built_app(self.out),
                         (self.out / 'Hydra.app', self.out / 'Hydra.app/Contents/MacOS/Hydra'))

    def test_finds_build_from_sources_without_branding_patch(self):
        binary = self.build('Chromium.app/Contents/MacOS/Chromium', 1)
        self.assertEqual(built_app(self.out), (self.out / 'Chromium.app', binary))

    def test_newest_build_wins_when_both_names_exist(self):
        hydra = self.build('Hydra.app/Contents/MacOS/Hydra', 2_000_000_000)
        legacy = self.build('Chromium.app/Contents/MacOS/Chromium', 1_000_000_000)
        self.assertEqual(built_app(self.out)[1], hydra)
        os.utime(legacy, ns=(3_000_000_000, 3_000_000_000))
        self.assertEqual(built_app(self.out)[1], legacy)


if __name__ == '__main__':
    unittest.main()

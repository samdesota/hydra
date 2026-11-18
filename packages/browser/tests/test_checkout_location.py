"""The Chromium checkout lives outside the repository, linked from .local/chromium."""
from contextlib import ExitStack
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import common
import hydra


class CheckoutLocationTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name).resolve()
        self.repository = base / 'repo'
        (self.repository / 'node_modules').mkdir(parents=True)
        self.local = self.repository / '.local'
        self.local.mkdir()
        self.checkout = self.local / 'chromium'
        self.home = base / 'home/chromium'
        stack = ExitStack()
        self.addCleanup(stack.close)
        for module in (common, hydra):
            stack.enter_context(patch.object(module, 'CHECKOUT', self.checkout))
        stack.enter_context(patch.object(hydra, 'CHROMIUM_HOME', self.home))
        stack.enter_context(patch.object(hydra, 'LOCAL', self.local))

    def test_relocate_moves_checkout_and_links_it(self):
        (self.checkout / 'src').mkdir(parents=True)
        (self.checkout / 'src/marker').write_text('kept')

        hydra.relocate()

        self.assertTrue(self.checkout.is_symlink())
        self.assertEqual(self.checkout.resolve(), self.home)
        self.assertEqual((self.home / 'src/marker').read_text(), 'kept')
        common.require_external_checkout()
        hydra.relocate()  # Already relocated: a no-op.

    def test_in_repository_checkout_is_rejected(self):
        (self.checkout / 'src').mkdir(parents=True)
        with self.assertRaisesRegex(RuntimeError, 'relocate'):
            common.require_external_checkout()

    def test_link_into_a_node_modules_tree_is_rejected(self):
        inside = self.repository / 'elsewhere/chromium'
        inside.mkdir(parents=True)
        self.checkout.symlink_to(inside)
        with self.assertRaisesRegex(RuntimeError, 'node_modules'):
            common.require_external_checkout()

    def test_relocate_refuses_existing_target(self):
        (self.checkout / 'src').mkdir(parents=True)
        self.home.mkdir(parents=True)
        with self.assertRaisesRegex(RuntimeError, 'already exists'):
            hydra.relocate()
        self.assertFalse(self.checkout.is_symlink())


if __name__ == '__main__':
    unittest.main()

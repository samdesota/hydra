"""Exercise preservation guarantees using real git apply in disposable trees."""
import difflib
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import patches


class PatchSafetyTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.src = self.root / "src"
        self.src.mkdir()
        subprocess.run(["git", "init", "--quiet", self.src], check=True)
        (self.src / "upstream.txt").write_text("before\n")
        (self.src / "unrelated.txt").write_text("user work\n")
        patchdir = self.root / "patches"
        patchdir.mkdir()
        (patchdir / "series").write_text("change.patch\n")
        (patchdir / "change.patch").write_text(''.join(difflib.unified_diff(
            ["before\n"], ["after\n"], fromfile="a/upstream.txt", tofile="b/upstream.txt")))
        (self.root / "overlay/owned").mkdir(parents=True)
        (self.root / "overlay/owned/ui.js").write_text("original UI\n")
        self.state = self.root / "state.json"

    def apply(self):
        patches.apply(self.root, self.src, self.state)

    def unapply(self):
        patches.unapply(self.root, self.src, self.state)

    def test_roundtrip_preserves_unrelated_changes(self):
        self.apply()
        self.apply()  # Applying twice must be safe.
        (self.src / "unrelated.txt").write_text("more user work\n")
        self.unapply()
        self.assertEqual((self.src / "upstream.txt").read_text(), "before\n")
        self.assertEqual((self.src / "unrelated.txt").read_text(), "more user work\n")
        self.assertFalse((self.src / "owned/ui.js").exists())
        self.assertFalse(self.state.exists())

    def test_existing_overlay_file_is_never_overwritten(self):
        (self.src / "owned").mkdir()
        (self.src / "owned/ui.js").write_text("user version\n")
        with self.assertRaisesRegex(RuntimeError, "overwrite"):
            self.apply()
        self.assertEqual((self.src / "upstream.txt").read_text(), "before\n")
        self.assertEqual((self.src / "owned/ui.js").read_text(), "user version\n")

    def test_upstream_conflict_leaves_no_partial_overlay(self):
        (self.src / "upstream.txt").write_text("upstream changed\n")
        with self.assertRaises(subprocess.CalledProcessError):
            self.apply()
        self.assertFalse((self.src / "owned/ui.js").exists())
        self.assertFalse(self.state.exists())

    def test_modified_overlay_blocks_unapply(self):
        self.apply()
        (self.src / "owned/ui.js").write_text("important edit\n")
        with self.assertRaisesRegex(RuntimeError, "preserve edits"):
            self.unapply()
        self.assertEqual((self.src / "upstream.txt").read_text(), "after\n")
        self.assertTrue(self.state.exists())

    def test_new_patch_definition_cannot_remove_old_changes(self):
        self.apply()
        with (self.root / "patches/change.patch").open("a") as file:
            file.write("\n")
        with self.assertRaisesRegex(RuntimeError, "definitions changed"):
            self.unapply()
        self.assertEqual((self.src / "owned/ui.js").read_text(), "original UI\n")

    def test_generated_refresh_preserves_checkout_and_unapply_record(self):
        self.apply()
        (self.root / "overlay/owned/ui.js").write_text("rebuilt UI\n")
        patches.refresh_generated(["owned/ui.js"], self.root, self.src, self.state)
        self.assertEqual((self.src / "owned/ui.js").read_text(), "rebuilt UI\n")
        self.assertEqual((self.src / "unrelated.txt").read_text(), "user work\n")
        self.unapply()
        self.assertFalse((self.src / "owned/ui.js").exists())

    def test_generated_refresh_refuses_checkout_edits(self):
        self.apply()
        (self.src / "owned/ui.js").write_text("important edit\n")
        (self.root / "overlay/owned/ui.js").write_text("rebuilt UI\n")
        with self.assertRaisesRegex(RuntimeError, "preserve edits"):
            patches.refresh_generated(["owned/ui.js"], self.root, self.src, self.state)
        self.assertEqual((self.src / "owned/ui.js").read_text(), "important edit\n")

    def test_generated_refresh_refuses_unapplied_source_changes(self):
        self.apply()
        (self.root / "overlay/owned/native.cc").write_text("new native code\n")
        with self.assertRaisesRegex(RuntimeError, "unapply and apply"):
            patches.refresh_generated(["owned/ui.js"], self.root, self.src, self.state)
        self.assertEqual((self.src / "owned/ui.js").read_text(), "original UI\n")

    def test_dependent_patches_are_checked_and_reversed_in_order(self):
        (self.root / "patches/second.patch").write_text(''.join(difflib.unified_diff(
            ["after\n"], ["final\n"], fromfile="a/upstream.txt", tofile="b/upstream.txt")))
        (self.root / "patches/series").write_text("change.patch\nsecond.patch\n")
        self.apply()
        self.assertEqual((self.src / "upstream.txt").read_text(), "final\n")
        self.unapply()
        self.assertEqual((self.src / "upstream.txt").read_text(), "before\n")


if __name__ == "__main__":
    unittest.main()

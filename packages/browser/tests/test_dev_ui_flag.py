"""Development-only native paths must stay behind the hydra_dev_ui build flag."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]
NATIVE = 'chrome/browser/ui/webui_browser/hydra'
GUARD = '#if BUILDFLAG(HYDRA_DEV_UI)'
# Switches, the Factory origin and the test handler, none of which release builds may honor.
DEVELOPMENT = re.compile(r'"hydra-ui-dir"|"hydra-agent-runtime"|127\.0\.0\.1:4310|"hydraTestExternalLink"')


def unguarded(source):
    """Return development-only lines that compile when HYDRA_DEV_UI is off."""
    stack, found = [], []
    for number, line in enumerate(source.splitlines(), 1):
        text = line.strip()
        if text.startswith('#if'):
            stack.append(text == GUARD)
        elif text.startswith(('#else', '#elif')):
            stack[-1] = False
        elif text.startswith('#endif'):
            stack.pop()
        elif not text.startswith('//') and DEVELOPMENT.search(text) and not any(stack):
            found.append(f'{number}: {text}')
    return found


def added(patch):
    """Return the lines a patch adds, which carry their own preprocessor guards."""
    return '\n'.join(line[1:] for line in patch.splitlines()
                     if line.startswith('+') and not line.startswith('+++'))


class DevUiFlagTest(unittest.TestCase):
    def test_checker_reports_missing_guards(self):
        use = 'Get("hydra-ui-dir");'
        self.assertEqual(unguarded(f'{GUARD}\n{use}\n#endif'), [])
        self.assertEqual(len(unguarded(use)), 1)
        self.assertEqual(len(unguarded(f'#if !defined(OFFICIAL_BUILD)\n{use}\n#endif')), 1)
        self.assertEqual(len(unguarded(f'{GUARD}\n#else\n{use}\n#endif')), 1)

    def test_overlay_sources_are_guarded(self):
        seen = 0
        for path in sorted((ROOT / 'overlay').rglob('*')):
            if path.suffix in ('.cc', '.h', '.mm'):
                source = path.read_text()
                seen += bool(DEVELOPMENT.search(source))
                self.assertEqual(unguarded(source), [], path.name)
        self.assertGreaterEqual(seen, 3)

    def test_patches_are_guarded(self):
        seen = 0
        for path in sorted((ROOT / 'patches').glob('*.patch')):
            source = added(path.read_text())
            seen += bool(DEVELOPMENT.search(source))
            self.assertEqual(unguarded(source), [], path.name)
        self.assertGreaterEqual(seen, 1)

    def test_flag_is_off_in_official_builds(self):
        build = (ROOT / 'overlay' / NATIVE / 'BUILD.gn').read_text()
        self.assertIn('hydra_dev_ui = !is_official_build', build)
        self.assertIn('"HYDRA_DEV_UI=$hydra_dev_ui"', build)


if __name__ == '__main__':
    unittest.main()

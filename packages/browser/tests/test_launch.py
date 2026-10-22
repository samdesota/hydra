"""Regression coverage for human browsing versus automated smoke launches."""
from contextlib import ExitStack
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import hydra


class LaunchTest(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        app = self.root / "Chromium.app"
        binary = app / "Contents/MacOS/Chromium"
        binary.parent.mkdir(parents=True)
        binary.touch()
        for name, value in (("OUT", self.root), ("LOCAL", self.root),
                            ("LOGS", self.root / "logs")):
            stack.enter_context(patch.object(hydra, name, value))
        stack.enter_context(patch.object(hydra.signing, "sign_if_configured", return_value=app))
        stack.enter_context(patch.dict(hydra.os.environ, {}, clear=True))
        self.run = stack.enter_context(patch.object(hydra, "run"))
        self.ui = stack.enter_context(patch.object(hydra, "ui"))

    def command(self):
        return [str(arg) for arg in self.run.call_args.args[0]]

    def test_development_does_not_opt_into_automation_or_override_identity(self):
        hydra.launch(["--dev"])
        args = self.command()
        self.assertIn("--remote-debugging-port=9222", args)
        self.assertIn("--user-data-dir=" + str(self.root / "profile"), args)
        self.assertIn("--restore-last-session", args)
        self.assertFalse(any(arg.startswith("--user-agent") for arg in args))
        for flag in ("--remote-debugging-port=0", "--enable-automation", "--remote-debugging-pipe"):
            self.assertNotIn(flag, args)
        self.ui.assert_called_once()

    def test_custom_port_and_explicit_user_agent_are_preserved(self):
        hydra.os.environ["HYDRA_DEBUG_PORT"] = "9333"
        hydra.launch(["--dev", "--user-agent=Explicit/1"])
        self.assertIn("--remote-debugging-port=9333", self.command())
        self.assertIn("--user-agent=Explicit/1", self.command())

    def test_invalid_or_automation_port_rejected_before_ui_launch(self):
        for port in ("0", "65536", "-1", "abc", "", "1.5"):
            with self.subTest(port=port):
                hydra.os.environ["HYDRA_DEBUG_PORT"] = port
                with self.assertRaisesRegex(RuntimeError, "HYDRA_DEBUG_PORT"):
                    hydra.launch(["--dev"])
        self.run.assert_not_called()
        self.ui.assert_not_called()

    def test_browser_prepares_runtime_but_does_not_launch_a_service(self):
        hydra.launch([])
        self.assertIn("--hydra-agent-runtime=" + str(self.root / "agents-worker"), self.command())
        runtime_commands = [call.args[0] for call in self.run.call_args_list[:-1]]
        self.assertEqual(len(runtime_commands), 1)
        self.assertTrue(str(runtime_commands[0][-1]).endswith("agents/tools/build.mjs"))

    def test_packaged_launch_does_not_enable_remote_debugging(self):
        hydra.launch([])
        self.assertFalse(any(arg.startswith("--remote-debugging") for arg in self.command()))
        self.ui.assert_not_called()


if __name__ == "__main__":
    unittest.main()

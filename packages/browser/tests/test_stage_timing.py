"""Timing must be opt-in and preserve errors, return values, and cancellation."""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from stage_timing import measured, stage
import shared_build


class StageTimingTest(unittest.TestCase):
    def test_disabled_does_not_read_clock_or_print(self):
        with patch.dict('os.environ', {'HYDRA_TIMINGS': '0'}), patch(
                'stage_timing.time.monotonic', side_effect=AssertionError('disabled')), redirect_stdout(io.StringIO()) as output:
            with stage('unused'):
                pass
        self.assertEqual(output.getvalue(), '')

    def test_success_preserves_result_and_reports_monotonic_duration(self):
        function = measured('example')(lambda: 42)
        with patch.dict('os.environ', {'HYDRA_TIMINGS': '1'}), patch(
                'stage_timing.time.monotonic', side_effect=[10, 12.5]), redirect_stdout(io.StringIO()) as output:
            self.assertEqual(function(), 42)
        event = json.loads(output.getvalue().removeprefix('HYDRA_TIMING '))
        self.assertEqual((event['stage'], event['seconds'], event['status']), ('example', 2.5, 'ok'))

    def test_command_failure_and_cancellation_are_reported_and_propagated(self):
        for error in (RuntimeError('command failed'), KeyboardInterrupt()):
            with self.subTest(error=error), patch.dict('os.environ', {'HYDRA_TIMINGS': '1'}), patch(
                    'shared_build._execute', side_effect=error), redirect_stdout(io.StringIO()) as output:
                with self.assertRaises(type(error)) as caught:
                    shared_build.execute(['codesign', Path('app')], Path('.'), Path('sign.log'))
            self.assertIs(caught.exception, error)
            event = json.loads(output.getvalue().removeprefix('HYDRA_TIMING '))
            self.assertEqual(event['status'], 'failed')
            self.assertEqual(event['command'], ['codesign', 'app'])
            self.assertEqual(event['log'], 'sign.log')

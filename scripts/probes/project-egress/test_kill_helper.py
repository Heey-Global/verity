import importlib.util
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('kill_helper', Path(__file__).with_name('kill-helper.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class KillHelperTests(unittest.TestCase):
    def fixture(self, root, children):
        task = root / '123/task/123'
        task.mkdir(parents=True)
        (task / 'children').write_text(' '.join(str(pid) for pid in children))
        for pid in children:
            directory = root / str(pid)
            directory.mkdir(exist_ok=True)
            (directory / 'cmdline').write_text('/usr/bin/python3\0/opt/verity-egress/project-egress-deadline.py\0--serve')

    def test_records_clock_only_after_successful_signal(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.fixture(root, [456])
            events = []
            with patch.object(module.os, 'kill', side_effect=lambda *args: events.append(args)), patch.object(
                    module.time, 'clock_gettime_ns', side_effect=lambda clock: events.append(clock) or 789), patch.object(
                    module, 'wait_for_exit', side_effect=lambda *args: events.append('exit-confirmed')):
                result = module.kill_helper(123, root)
            self.assertEqual(events, [(456, signal.SIGKILL), time.CLOCK_BOOTTIME, 'exit-confirmed', time.CLOCK_BOOTTIME])
            self.assertEqual(result['killedAtBootNs'], '789')

    def test_waits_through_pending_signal_delivery(self):
        with patch.object(module, 'process_state', side_effect=['R', 'S', 'Z']), patch.object(
                module.time, 'sleep') as sleep:
            module.wait_for_exit(456, Path('/proc'))
        self.assertEqual(sleep.call_count, 2)

    def test_refuses_to_wait_beyond_the_proof_budget(self):
        with patch.object(module, 'process_state', return_value='R'), patch.object(
                module.time, 'monotonic', side_effect=[0, 2]), self.assertRaises(TimeoutError):
            module.wait_for_exit(456, Path('/proc'))

    def test_refuses_missing_or_ambiguous_helpers(self):
        for children in ([], [456, 789]):
            with self.subTest(children=children), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                self.fixture(root, children)
                with patch.object(module.os, 'kill') as kill, self.assertRaises(ValueError):
                    module.kill_helper(123, root)
                kill.assert_not_called()

    def test_does_not_emit_timestamp_after_signal_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.fixture(root, [456])
            with patch.object(module.os, 'kill', side_effect=ProcessLookupError), patch.object(
                    module.time, 'clock_gettime_ns') as clock, self.assertRaises(ProcessLookupError):
                module.kill_helper(123, root)
            clock.assert_not_called()

    def test_terminates_a_real_disposable_child_before_sampling_host_clock(self):
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
        try:
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                self.fixture(root, [child.pid])
                (root / str(child.pid) / 'stat').symlink_to(f'/proc/{child.pid}/stat')
                before = time.clock_gettime_ns(time.CLOCK_BOOTTIME)
                native_clock = time.clock_gettime_ns
                observations = []

                def sample(clock):
                    observations.append(module.process_state(child.pid, Path('/proc')))
                    return native_clock(clock)

                with patch.object(module.time, 'clock_gettime_ns', side_effect=sample):
                    result = module.kill_helper(123, root)
                self.assertIn(observations[1], ('gone', 'Z'))
                after = time.clock_gettime_ns(time.CLOCK_BOOTTIME)
                self.assertEqual(child.wait(timeout=5), -signal.SIGKILL)
                self.assertLessEqual(before, int(result['killedAtBootNs']))
                self.assertLessEqual(int(result['killedAtBootNs']), int(result['exitedAtBootNs']))
                self.assertLessEqual(int(result['exitedAtBootNs']), after)
        finally:
            if child.poll() is None:
                child.kill()
            child.wait()


if __name__ == '__main__':
    unittest.main()

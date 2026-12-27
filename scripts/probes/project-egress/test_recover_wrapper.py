"""Exercise the shipped recovery script with an isolated state directory and manager."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[3] / 'deploy/host/verity-egress-recover'
MOCK = r'''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
root = Path(os.environ['RECOVER_FIXTURE'])
command, args = Path(sys.argv[0]).name, sys.argv[1:]
units = json.loads((root / 'units').read_text())
if command == 'id':
    print(0)
elif args[0] == 'show':
    if units.get('unreachable'):
        sys.exit(1)
    name = args[1].removeprefix('--property=')
    print(units[args[-1]].get(name, 'loaded'))
else:
    with (root / 'calls').open('a') as calls:
        calls.write(' '.join(args) + '\n')
    if args[0] == 'start' and units.get('starts', True):
        units[args[-1]]['ActiveState'] = 'active'
        (root / 'units').write_text(json.dumps(units))
'''
HOST, BOOT = 'verity-egress-host.service', 'verity-egress-bootstrap.service'


class RecoverTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        (self.root / 'bin').mkdir()
        for name in ('id', 'systemctl'):
            path = self.root / 'bin' / name
            path.write_text(MOCK)
            path.chmod(0o755)
        self.state = self.root / 'state'
        self.state.mkdir()
        for name in ('provision.lock', 'install.lock'):
            (self.state / name).touch()

    def run_script(self, host, boot='active', **extra):
        (self.root / 'units').write_text(json.dumps(
            {HOST: {'ActiveState': host}, BOOT: {'ActiveState': boot}, **extra}))
        return subprocess.run(['bash', str(SCRIPT)], capture_output=True, text=True, env={
            'PATH': f"{self.root / 'bin'}:/usr/bin:/bin",
            'RECOVER_FIXTURE': str(self.root), 'VERITY_EGRESS_STATE_DIR': str(self.state)})

    def outcome(self, *args, **extra):
        result = self.run_script(*args, **extra)
        self.assertEqual(result.returncode, 0, result.stderr)
        value = json.loads(result.stdout)
        self.assertEqual(value['version'], 1)
        return value['outcome']

    def calls(self):
        path = self.root / 'calls'
        return path.read_text().splitlines() if path.exists() else []

    def test_starts_only_a_failed_controller(self):
        self.assertEqual(self.outcome('failed'), 'started')
        self.assertEqual(self.calls(), [f'reset-failed {BOOT} {HOST}', f'start {HOST}'])

    def test_starts_after_a_failed_prerequisite(self):
        self.assertEqual(self.outcome('inactive', 'failed'), 'started')

    def test_reports_a_controller_that_fails_again(self):
        self.assertEqual(self.outcome('failed', starts=False), 'start_failed')

    def test_leaves_every_other_state_to_its_owner(self):
        for host, expected in (('active', 'active'), ('activating', 'busy'),
                               ('deactivating', 'busy'), ('inactive', 'stopped')):
            with self.subTest(host=host):
                self.assertEqual(self.outcome(host), expected)
        self.assertEqual(self.calls(), [])

    def test_never_races_provisioning_or_its_host_job(self):
        for name in ('provision.lock', 'install.lock'):
            with self.subTest(lock=name), (self.state / name).open() as held:
                fcntl.flock(held, fcntl.LOCK_EX)
                self.assertEqual(self.outcome('failed'), 'busy')
        self.assertEqual(self.calls(), [])

    def test_leaves_an_interrupted_activation_to_provisioning(self):
        (self.state / 'install-transaction.json').write_text('{}')
        self.assertEqual(self.outcome('failed'), 'recovery_required')
        self.assertEqual(self.calls(), [])

    def test_an_unreachable_manager_is_not_an_outcome(self):
        self.assertNotEqual(self.run_script('failed', unreachable=True).returncode, 0)

    def test_releases_the_installation_lock_before_starting(self):
        # The controller records `ready` under this lock and skips it when held.
        text = SCRIPT.read_text()
        self.assertLess(text.index('exec 6<&-'), text.index('systemctl start'))


if __name__ == '__main__':
    unittest.main()

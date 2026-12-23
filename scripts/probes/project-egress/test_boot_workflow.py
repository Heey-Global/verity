"""Regression tests for the boot workflow's routing and immutable VM inputs."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parent


class ChangedInputsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.output = self.root / 'outputs'
        self.git('init', '-q', '--initial-branch=main')
        self.import_commits(
            'commit refs/heads/main\nmark :1\n'
            'committer Test <test@example.com> 0 +0000\ndata 0\n'
        )
        self.base = self.git('rev-parse', 'HEAD')

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.root, text=True).strip()

    def import_commits(self, commands):
        # Build synthetic merge objects in the fixture without invoking checkout
        # hooks or signing commits in the project's repository.
        subprocess.run(
            ['git', 'fast-import', '--quiet'], cwd=self.root, input=commands, text=True, check=True,
        )

    def classify(self, base, head):
        self.output.unlink(missing_ok=True)
        subprocess.run(
            ['bash', SCRIPTS / 'boot-changed-inputs.sh'],
            cwd=self.root,
            env={**os.environ, 'PR_BASE': base, 'PR_HEAD': head, 'GITHUB_OUTPUT': str(self.output)},
            check=True,
        )
        return tuple(self.output.read_text().splitlines())

    def test_routes_changed_inputs_from_the_merge_checkout(self):
        cases = [
            ('docs/notes\npackages/server/looks-like-source.md', False, False, False),
            ('scripts/probes/project-egress/test_boot_vm.py', True, False, False),
            ('scripts/probes/project-egress/test_native_profile.py', True, False, False),
            ('scripts/probes/project-egress/boot-vm.py', True, True, True),
            ('scripts/probes/project-egress/vm-pins.env', True, True, True),
            ('.github/workflows/project-egress-boot.yml', True, True, True),
            ('deploy/docker-compose.yml', True, False, True),
            ('scripts/project-egress-managed.py', True, False, True),
            ('scripts/project-egress-install.py', True, False, True),
            ('scripts/build-project-egress-release.mjs', False, False, True),
            ('deploy/host/verity-egress-provision', True, False, True),
            ('packages/server/src/project-egress-build-host.ts', True, False, True),
            ('packages/server/src/project-egress-lifecycle.ts', False, False, True),
            ('deploy/verity-sandbox.Dockerfile', False, False, True),
            ('deploy/gvisor/versions.env', False, False, True),
            ('scripts/build-project-egress-host.mjs', False, False, True),
            ('agent-seed/hooks/pre-push', False, False, True),
            ('features/verity-sandbox-toolkit/bin/tool', False, False, True),
            ('package-lock.json', False, False, True),
            ('packages/mobile/src/client.ts', False, False, False),
            ('packages/mobile/package.json', False, False, True),
        ]
        for index, (path, *expected) in enumerate(cases):
            with self.subTest(path=path):
                branch = f'refs/heads/change-{index}'
                merge = f'refs/heads/merge-{index}'
                add_path = f'M 100644 inline {json.dumps(path)}\ndata 0\n'
                committer = 'committer Test <test@example.com> 0 +0000\ndata 0\n'
                self.import_commits(
                    f'commit {branch}\nmark :1\n{committer}from {self.base}\n{add_path}\n'
                    f'commit {merge}\n{committer}from {self.base}\nmerge :1\n{add_path}\n'
                )
                head = self.git('rev-parse', branch)
                self.git('symbolic-ref', 'HEAD', merge)
                self.assertEqual(self.classify(self.base, head), tuple(
                    f'{job}={str(value).lower()}'
                    for job, value in zip(('evidence', 'preflight', 'topology'), expected)
                ))

    def test_dispatch_and_unexpected_checkout_run_every_check(self):
        all_checks = ('evidence=true', 'preflight=true', 'topology=true')
        self.assertEqual(self.classify('', ''), all_checks)
        self.assertEqual(self.classify(self.base, self.git('rev-parse', 'HEAD')), all_checks)


class GuestImageTests(unittest.TestCase):
    def test_verifies_restored_and_downloaded_images(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            pins = root / 'scripts/probes/project-egress/vm-pins.env'
            pins.parent.mkdir(parents=True)
            valid_bytes = b'pinned guest image'
            pins.write_text(
                'EGRESS_VM_URL=https://example.invalid/guest.img\n'
                f'EGRESS_VM_SHA256={hashlib.sha256(valid_bytes).hexdigest()}\n'
            )
            shell_env = root / 'mock-curl.sh'
            shell_env.write_text(
                'curl() { cp -- "$TEST_DOWNLOAD" "${@: -1}" && touch -- downloaded; }\n'
            )
            download = root / 'source.img'
            download.write_bytes(valid_bytes)
            image = root / 'egress-base.img'
            marker = root / 'downloaded'

            def prepare_image():
                return subprocess.run(
                    ['bash', SCRIPTS / 'boot-download-image.sh'], cwd=root, capture_output=True,
                    env={
                        **os.environ, 'RUNNER_TEMP': temporary, 'TEST_DOWNLOAD': str(download),
                        'BASH_ENV': str(shell_env),
                    },
                )

            image.write_bytes(valid_bytes)
            self.assertEqual(prepare_image().returncode, 0)
            self.assertFalse(marker.exists())

            image.write_bytes(b'corrupt restored image')
            self.assertEqual(prepare_image().returncode, 0)
            self.assertTrue(marker.exists())
            self.assertEqual(image.read_bytes(), valid_bytes)

            image.unlink()
            download.write_bytes(b'corrupt download')
            self.assertNotEqual(prepare_image().returncode, 0)
            self.assertFalse(image.exists())

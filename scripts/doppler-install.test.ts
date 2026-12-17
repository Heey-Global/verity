import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const installer = readFileSync('features/verity-sandbox-toolkit/install.sh', 'utf8');
const section = installer.match(/# ─+ F3\. Doppler CLI[^]*?(?=# ─+ F3b\.)/u)?.[0];
if (!section) throw new Error('Doppler installer section missing');

// Exercise the actual installer block without downloading or writing to /usr/local.
function install(option?: string) {
  return execFileSync(
    'bash',
    [
      '-euc',
      `
    DOPPLER_VERSION=test DOPPLER_ARCH=amd64 DOWNLOAD_DIR=/unused DOPPLER_SHA256=expected
    fetch_release_tarball() { echo fetch; }
    verify_release_tarball() { echo "verify $1"; }
    tar() { echo unpack; }
    install_trusted_cli_ownership() { echo ownership; }
    doppler() { echo "doppler $1"; }
    ${section}
  `,
    ],
    { encoding: 'utf8', env: { INSTALLDOPPLER: option } },
  );
}

it('skips even the CLI download and version probe when disabled', () => {
  expect(install('false')).toBe('');
});

it.each([undefined, 'true'])('keeps verified CLI installation for %s', (option) => {
  expect(install(option)).toContain(
    'fetch\nverify expected\nunpack\nownership\ndoppler --version\n',
  );
});

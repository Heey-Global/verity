import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { withCosignBinary } from './cosign-binary.js';

const exec = promisify(execFile);
export const SERVER_IMAGE_SIGNING_IDENTITY =
  'https://github.com/Heey-Global/verity/.github/workflows/release.yml@refs/heads/main';
export const SERVER_IMAGE_SIGNING_ISSUER = 'https://token.actions.githubusercontent.com';

type CosignExecute = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number },
) => Promise<unknown>;

const executeCosign: CosignExecute = (_file, args, options) =>
  withCosignBinary((file, tufRoot) =>
    exec(file, args, {
      ...options,
      env: { ...process.env, TUF_ROOT: tufRoot },
    }),
  );

/** Networked admission checks the image before the isolated Updater executes it. */
export function verifyServerImage(image: string, execute?: CosignExecute): Promise<void> {
  return verifyReleaseImage(
    image,
    'ghcr.io/heey-global/verity/verity-server',
    'Server image',
    execute,
  );
}

export async function verifyReleaseImage(
  image: string,
  repository: string,
  label: string,
  execute: CosignExecute = executeCosign,
): Promise<void> {
  const [name, digest, extra] = image.split('@');
  if (name !== repository || extra !== undefined || !/^sha256:[a-f0-9]{64}$/.test(digest ?? '')) {
    throw new Error(`${label} verification requires an official digest`);
  }
  try {
    await execute(
      '/usr/local/bin/cosign',
      [
        'verify',
        '--certificate-oidc-issuer',
        SERVER_IMAGE_SIGNING_ISSUER,
        '--certificate-identity',
        SERVER_IMAGE_SIGNING_IDENTITY,
        image,
      ],
      { timeout: 120_000, maxBuffer: 2 * 1024 * 1024 },
    );
  } catch {
    throw new Error(`${label} signature verification failed`);
  }
}

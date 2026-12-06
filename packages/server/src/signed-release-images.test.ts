import { expect, it, vi } from 'vitest';
import { createSignedReleaseImageResolver } from './signed-release-images.js';
import { verifyReleaseImage } from './self-update/server-image-verify.js';

const repositories = [
  'ghcr.io/heey-global/verity/verity-sandbox',
  'ghcr.io/heey-global/verity/verity-preview-connector',
];

it.each(repositories)(
  'shares in-flight checks and pins %s by verified digest',
  async (repository) => {
    const ref = `${repository}:v1.2.3`;
    const image = `${repository}@sha256:${'a'.repeat(64)}`;
    const resolve = vi.fn().mockResolvedValue(image);
    const execute = vi.fn().mockResolvedValue(undefined);
    const admit = createSignedReleaseImageResolver({
      repository,
      label: 'release image',
      resolve,
      verify: (candidate, repo, label) => verifyReleaseImage(candidate, repo, label, execute),
    });

    expect(await Promise.all([admit(ref), admit(ref, true), admit(image)])).toEqual([
      image,
      image,
      image,
    ]);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(await admit(`${ref}@${image.split('@')[1]}`)).toBe(image);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[1]).toEqual([
      'verify',
      '--certificate-oidc-issuer',
      'https://token.actions.githubusercontent.com',
      '--certificate-identity',
      'https://github.com/Heey-Global/verity/.github/workflows/release.yml@refs/heads/main',
      image,
    ]);
    resolve.mockRejectedValue(new Error('registry offline'));
    expect(await admit(ref, true)).toBe(image);
    expect(await admit(ref)).toBe(image);
    expect(resolve).toHaveBeenCalledTimes(2);
    await expect(admit(`${repository}:v1.2.4`)).rejects.toThrow('digest resolution failed');
  },
);

it('rejects unverified artifacts and retries failures without substituting a mutable tag', async () => {
  const repository = repositories[0]!;
  const ref = `${repository}:v1.2.3`;
  const image = `${repository}@sha256:${'a'.repeat(64)}`;
  const resolve = vi.fn().mockResolvedValue(image);
  const verify = vi
    .fn()
    .mockRejectedValueOnce(new Error('invalid signer'))
    .mockResolvedValue(undefined);
  const admit = createSignedReleaseImageResolver({
    repository,
    label: 'Sandbox image',
    resolve,
    verify,
  });

  await expect(admit(ref)).rejects.toThrow('invalid signer');
  expect(await admit(ref)).toBe(image);
  resolve.mockResolvedValueOnce(image.replace('heey-global', 'other'));
  await expect(admit(ref, true)).rejects.toThrow('official digest');
  resolve.mockResolvedValueOnce(ref);
  await expect(admit(ref, true)).rejects.toThrow('official digest');
  expect(verify).toHaveBeenCalledTimes(2);
});

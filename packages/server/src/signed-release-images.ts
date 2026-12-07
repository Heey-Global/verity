import { resolvePublicOciTagDigest, resolveWithTimeout } from './oci-ref.js';
import { verifyReleaseImage } from './self-update/server-image-verify.js';

export function isImageFromRepository(reference: string, repository: string): boolean {
  const name = reference.split('@', 1)[0]!;
  const colon = name.lastIndexOf(':');
  return (colon > name.lastIndexOf('/') ? name.slice(0, colon) : name).toLowerCase() === repository;
}

export function createSignedReleaseImageResolver({
  repository,
  label,
  resolve = resolvePublicOciTagDigest,
  verify = verifyReleaseImage,
}: {
  repository: string;
  label: string;
  resolve?: typeof resolvePublicOciTagDigest;
  verify?: typeof verifyReleaseImage;
}): (reference: string, forceRefresh?: boolean) => Promise<string> {
  const resolved = new Map<string, { image: string; expiresAt: number }>();
  const resolutions = new Map<string, Promise<string>>();
  const signatures = new Map<string, Promise<void>>();

  async function resolveAndVerify(reference: string): Promise<string> {
    const at = reference.indexOf('@');
    let image = at === -1 ? reference : repository + reference.slice(at);
    if (at === -1) {
      try {
        image = await resolveWithTimeout(() => {
          const tag = reference.slice(repository.length) || ':latest';
          return resolve(repository + tag, AbortSignal.timeout(10_000));
        }, 10_000);
      } catch (cause) {
        const previous = resolved.get(reference);
        if (previous !== undefined) {
          resolved.set(reference, { image: previous.image, expiresAt: Date.now() + 30_000 });
          return previous.image;
        }
        throw new Error(`${label} digest resolution failed`, { cause });
      }
    }
    const [name, digest, extra] = image.split('@');
    if (name !== repository || extra !== undefined || !/^sha256:[a-f0-9]{64}$/.test(digest ?? '')) {
      throw new Error(`${label} verification requires an official digest`);
    }
    let signature = signatures.get(image);
    if (signature === undefined) {
      signature = verify(image, repository, label).catch((error: unknown) => {
        signatures.delete(image);
        throw error;
      });
      signatures.set(image, signature);
    }
    await signature;
    resolved.set(reference, { image, expiresAt: Date.now() + 5 * 60_000 });
    return image;
  }

  return async (reference, forceRefresh = false) => {
    if (!isImageFromRepository(reference, repository)) {
      throw new Error(`${label} requires the official image repository`);
    }
    const cached = resolved.get(reference);
    if (!forceRefresh && cached !== undefined && cached.expiresAt > Date.now()) return cached.image;
    let pending = resolutions.get(reference);
    if (pending === undefined) {
      pending = resolveAndVerify(reference).finally(() => resolutions.delete(reference));
      resolutions.set(reference, pending);
    }
    return await pending;
  };
}

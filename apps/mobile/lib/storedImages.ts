import { Directory, File, Paths } from 'expo-file-system';

/**
 * Content-addressed images kept on this device: a stored attachment's bytes
 * never change, so one download serves every later view. Kept per server under
 * the cache directory, which the system may purge, and forgotten with the
 * server's credentials.
 */

/** FNV-1a of the whole URL, so two servers never share a directory. */
function urlKey(baseUrl: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < baseUrl.length; index += 1) {
    hash ^= baseUrl.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function serverDirectory(baseUrl: string): Directory {
  const readable = baseUrl.replace(/[^A-Za-z0-9.-]/g, '_').slice(0, 60);
  return new Directory(Paths.cache, 'verity-attachments', `${readable}-${urlKey(baseUrl)}`);
}

/** Bumped when a server's images are forgotten: a download started before
 * must not put an image of the forgotten credentials back. */
const generations = new Map<string, number>();

export function storedImageGeneration(baseUrl: string): number {
  return generations.get(baseUrl) ?? 0;
}

/** The lasting file for the image with this SHA-256 on this server. */
export function storedImage(baseUrl: string, hash: string): File {
  return new File(serverDirectory(baseUrl), hash);
}

/** Makes room for a new stored image of this server. */
export function prepareStoredImages(baseUrl: string): void {
  serverDirectory(baseUrl).create({ intermediates: true, idempotent: true });
}

/** Deletes every image kept for this server; part of forgetting the server. */
export function forgetStoredImages(baseUrl: string): void {
  generations.set(baseUrl, storedImageGeneration(baseUrl) + 1);
  try {
    const directory = serverDirectory(baseUrl);
    if (directory.exists) directory.delete();
  } catch {
    // Best effort: the system may purge the cache directory as well.
  }
}

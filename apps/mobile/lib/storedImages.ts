import { Directory, File, Paths } from 'expo-file-system';

/**
 * Content-addressed images kept on this device: a stored attachment's bytes
 * never change, so one download serves every later view. Kept per server under
 * the cache directory, which the system may purge, and forgotten with the
 * server's credentials.
 */
function serverDirectory(baseUrl: string): Directory {
  // The scheme stays in the name: http and https of one host are two servers.
  const server = baseUrl.replace(/[^A-Za-z0-9.-]/g, '_');
  return new Directory(Paths.cache, 'verity-attachments', server.slice(0, 80));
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
  try {
    const directory = serverDirectory(baseUrl);
    if (directory.exists) directory.delete();
  } catch {
    // Best effort: the system may purge the cache directory as well.
  }
}

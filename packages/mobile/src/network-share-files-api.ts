import { z } from 'zod';

import type { TransportRequestInit } from './api.js';
import { uploadBodyWithMimeType } from './upload-body.js';

// The files in a project's network share folders, for the session explorer.
// Every call acts for the signed-in person with their own level in the folder;
// paths are relative to the granted folder. `VerityClient` carries these
// calls on `networkShares` (docs/adr/0029-module-boundaries-and-file-size.md).

/** The largest file the server reads or writes on a network share. */
export const NETWORK_SHARE_MAX_FILE_BYTES = 10_000_000;

const networkShareEntrySchema = z.object({
  name: z.string(),
  kind: z.enum(['file', 'folder']),
  size: z.number().int().nonnegative(),
  /** Relative to the granted folder. */
  path: z.string(),
});
export type NetworkShareEntry = z.infer<typeof networkShareEntrySchema>;

const networkShareListingSchema = z.object({
  path: z.string(),
  entries: z.array(networkShareEntrySchema),
});
export type NetworkShareListing = z.infer<typeof networkShareListingSchema>;

const networkShareTextSchema = z.object({
  path: z.string(),
  content: z.string(),
  /** Pass back to save over exactly this content. */
  version: z.string(),
  size: z.number().int().nonnegative(),
});
export type NetworkShareText = z.infer<typeof networkShareTextSchema>;

const placedSchema = z.object({ folderId: z.string(), path: z.string() });
const pathSchema = z.object({ path: z.string() });

type Request = (path: string, init: TransportRequestInit) => Promise<Response>;
const json = (method: string, body: unknown): TransportRequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** The network share file calls, bound to the client's `request` and upload transport. */
export function networkShareFilesClient(request: Request, upload: Request, baseUrl: () => string) {
  const folder = (projectId: string, folderId: string) =>
    `/projects/${encodeURIComponent(projectId)}/network-shares/folders/${encodeURIComponent(folderId)}`;
  // Percent-encoded explicitly, as every upload is: React Native's
  // URLSearchParams polyfill must not decide how a name with an umlaut travels.
  const at = (path: string) => `path=${encodeURIComponent(path)}`;
  return {
    listFolderEntries: async (
      projectId: string,
      folderId: string,
      path = '',
    ): Promise<NetworkShareListing> => {
      const res = await request(`${folder(projectId, folderId)}/entries?${at(path)}`, {
        method: 'GET',
      });
      return networkShareListingSchema.parse(await res.json());
    },
    /** A text file for preview or editing; other files answer 415. */
    readText: async (
      projectId: string,
      folderId: string,
      path: string,
    ): Promise<NetworkShareText> => {
      const res = await request(`${folder(projectId, folderId)}/content?${at(path)}`, {
        method: 'GET',
      });
      return networkShareTextSchema.parse(await res.json());
    },
    /** Where "Open with another app" downloads from; the caller sends the bearer. */
    downloadUrl: (projectId: string, folderId: string, path: string): string =>
      `${baseUrl()}${folder(projectId, folderId)}/download?${at(path)}`,
    download: async (projectId: string, folderId: string, path: string): Promise<Blob> => {
      const res = await request(`${folder(projectId, folderId)}/download?${at(path)}`, {
        method: 'GET',
      });
      return res.blob();
    },
    /** Saves text over `expectedVersion`, or creates the file when it is null. */
    saveText: async (
      projectId: string,
      folderId: string,
      path: string,
      content: string,
      expectedVersion: string | null,
    ): Promise<NetworkShareText> => {
      const res = await request(
        `${folder(projectId, folderId)}/content`,
        json('PUT', { path, content, expectedVersion }),
      );
      return networkShareTextSchema.parse(await res.json());
    },
    /** A new file in `parent`; an existing name is never replaced. */
    uploadFile: async (
      projectId: string,
      folderId: string,
      file: { parent: string; fileName: string; data: Blob },
    ): Promise<{ path: string }> => {
      const res = await upload(
        `${folder(projectId, folderId)}/files?${at(file.parent)}&name=${encodeURIComponent(file.fileName)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body: uploadBodyWithMimeType(file.data),
        },
      );
      return pathSchema.parse(await res.json());
    },
    createFolder: async (projectId: string, folderId: string, path: string) => {
      const res = await request(
        `${folder(projectId, folderId)}/directories`,
        json('POST', { path }),
      );
      return pathSchema.parse(await res.json());
    },
    rename: async (
      projectId: string,
      folderId: string,
      item: { path: string; kind: 'file' | 'folder'; newName: string },
    ) => {
      const res = await request(`${folder(projectId, folderId)}/rename`, json('POST', item));
      return placedSchema.parse(await res.json());
    },
    /** Moves within the folder or, with `toFolderId`, to another writable folder on the same share. */
    move: async (
      projectId: string,
      folderId: string,
      item: { path: string; kind: 'file' | 'folder'; toPath: string; toFolderId?: string },
    ) => {
      const res = await request(`${folder(projectId, folderId)}/move`, json('POST', item));
      return placedSchema.parse(await res.json());
    },
    /** Deletes for good: a file as it is now, a folder only when it is empty. */
    remove: async (
      projectId: string,
      folderId: string,
      item: { path: string; kind: 'file' | 'folder' },
    ): Promise<void> => {
      await request(`${folder(projectId, folderId)}/delete`, json('POST', item));
    },
  };
}

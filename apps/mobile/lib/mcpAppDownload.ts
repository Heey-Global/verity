import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { randomUUID } from 'expo-crypto';
import type {
  McpUiDownloadFileRequest,
  McpUiDownloadFileResult,
} from '@modelcontextprotocol/ext-apps/app-bridge';
import { loadSharingModule } from './sessionFileUi';

/** Files per request and their decoded size in total. */
export const MAX_DOWNLOAD_FILES = 10;
export const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

export interface McpAppDownload {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

/**
 * Turn a `ui/download-file` request into files. Only embedded contents are accepted:
 * a resource link would make the host fetch an address the app chose, with whatever
 * network position and credentials the host has.
 */
export function mcpAppDownloads(
  params: McpUiDownloadFileRequest['params'],
): McpAppDownload[] | string {
  const contents: unknown = (params as { contents?: unknown }).contents;
  if (!Array.isArray(contents) || contents.length === 0) return 'Nothing to download.';
  if (contents.length > MAX_DOWNLOAD_FILES) return 'Too many files in one download.';
  const files: McpAppDownload[] = [];
  let total = 0;
  for (const entry of contents as unknown[]) {
    const item = entry as { type?: unknown; resource?: unknown };
    if (item?.type !== 'resource' || typeof item.resource !== 'object' || !item.resource)
      return 'Only files embedded by the app can be downloaded.';
    const resource = item.resource as Record<string, unknown>;
    if (typeof resource.uri !== 'string') return 'A file has no name.';
    let bytes: Uint8Array;
    if (typeof resource.blob === 'string') {
      // Checked before decoding, so an oversized request is not decoded first.
      if ((resource.blob.length * 3) / 4 > MAX_DOWNLOAD_BYTES) return 'The download is too large.';
      try {
        bytes = Uint8Array.from(atob(resource.blob), (char) => char.charCodeAt(0));
      } catch {
        return 'A file is not valid base64.';
      }
    } else if (typeof resource.text === 'string') {
      bytes = new TextEncoder().encode(resource.text);
    } else return 'A file has no content.';
    total += bytes.byteLength;
    if (total > MAX_DOWNLOAD_BYTES) return 'The download is too large.';
    const mimeType =
      typeof resource.mimeType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(resource.mimeType)
        ? resource.mimeType
        : 'application/octet-stream';
    const base = downloadName(resource.uri);
    // Files of one request share a folder, and iOS file names ignore case: a repeated
    // name must not overwrite an earlier file.
    const taken = (candidate: string) =>
      files.some((file) => file.name.toLowerCase() === candidate.toLowerCase());
    let name = base;
    for (let n = 2; taken(name); n++) name = `${n}-${base}`;
    files.push({ name, mimeType, bytes });
  }
  return files;
}

/** The last path segment of the resource URI, reduced to one plain file name. */
export function downloadName(uri: string): string {
  let segment = uri.split(/[?#]/)[0]!.split('/').pop() ?? '';
  try {
    segment = decodeURIComponent(segment);
  } catch {
    // Keep the raw segment; it is sanitized below.
  }
  // Shortened first, so the cut cannot leave a leading dot (a hidden file) behind.
  const name = segment
    .replace(/[^\w.-]/g, '_')
    .slice(-120)
    .replace(/^\.+/, '');
  return name || 'download';
}

let downloading = false;

/** Host handler for `ui/download-file`; failures are reported to the app, not thrown. */
export async function downloadMcpAppFiles(
  params: McpUiDownloadFileRequest['params'],
): Promise<McpUiDownloadFileResult> {
  const files = mcpAppDownloads(params);
  if (typeof files === 'string') return { isError: true, content: [{ type: 'text', text: files }] };
  // One download at a time: a view looping requests would otherwise stack confirmation
  // dialogs or share sheets the person cannot get out of.
  if (downloading)
    return { isError: true, content: [{ type: 'text', text: 'Another download is open.' }] };
  downloading = true;
  try {
    if (Platform.OS === 'web') {
      // The browser saves without asking, so the host asks: the app, not the person,
      // starts the request and picks the names.
      const names = files.map((file) => file.name).join(', ');
      if (!window.confirm(`Download ${names}?`))
        return { isError: true, content: [{ type: 'text', text: 'Download cancelled.' }] };
      for (const file of files) {
        const url = URL.createObjectURL(
          // Never the app's type: a browser that ignores `download` would open an HTML
          // or SVG file as a page of Verity's own origin.
          new Blob([file.bytes as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }),
        );
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = file.name;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
      return {};
    }
    const sharing = await loadSharingModule();
    if (sharing === undefined || !(await sharing.isAvailableAsync()))
      return { isError: true, content: [{ type: 'text', text: 'Saving files is not available.' }] };
    // One folder per request, so files of the same name from two downloads do not collide.
    const directory = new Directory(Paths.cache, 'mcp-app-downloads', randomUUID());
    directory.create({ intermediates: true, idempotent: true });
    // The share sheet is the confirmation: the person picks where the file goes or cancels.
    for (const file of files) {
      const target = new File(directory, file.name);
      target.write(file.bytes);
      await sharing.shareAsync(target.uri, { mimeType: file.mimeType, dialogTitle: file.name });
    }
    return {};
  } catch {
    return { isError: true, content: [{ type: 'text', text: 'The file could not be saved.' }] };
  } finally {
    downloading = false;
  }
}

import type { AttachmentUpload } from '@verity/mobile';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

/**
 * Photos and files of a message to Verity that has not reached the server yet.
 *
 * The outbox itself lives in AsyncStorage, which is no place for megabytes of
 * base64: on a device each attachment is kept as a file of its own under the
 * documents folder and the entry names it. The name is relative because iOS may
 * move the app's container on an update, which changes every absolute path. The
 * web has no such folder, so there the bytes stay in the entry.
 */
type ImageMediaType = Extract<AttachmentUpload, { kind: 'image' }>['mediaType'];

export type OutboxAttachment = (
  | { kind: 'image'; mediaType: ImageMediaType }
  | { kind: 'file'; mediaType: string; fileName: string }
) &
  ({ path: string } | { data: string });

const FOLDER = 'verity-outbox';

/** A request id as the server takes it: one plain path segment, never `..` or empty. */
const REQUEST_ID = /^[A-Za-z0-9_-]{8,100}$/;

function folderOf(requestId: string): Directory {
  if (!REQUEST_ID.test(requestId)) throw new Error('Not a request id.');
  return new Directory(Paths.document, FOLDER, requestId);
}

/** Keeps a message's attachments until it is delivered or discarded. */
export function keepOutboxAttachments(
  requestId: string,
  uploads: readonly AttachmentUpload[],
): OutboxAttachment[] {
  if (Platform.OS === 'web') return uploads.map((upload) => ({ ...upload }));
  const folder = folderOf(requestId);
  folder.create({ intermediates: true, idempotent: true });
  try {
    return uploads.map(({ data, ...upload }, index) => {
      const path = `${FOLDER}/${requestId}/${String(index)}`;
      const file = new File(Paths.document, path);
      file.create({ overwrite: true });
      file.write(data, { encoding: 'base64' });
      return { ...upload, path };
    });
  } catch (error) {
    // Half a message is not kept: the caller still has all of it.
    dropOutboxAttachments(requestId);
    throw error;
  }
}

/** The attachments as the server takes them, read back from their files. */
export async function readOutboxAttachments(
  attachments: readonly OutboxAttachment[],
): Promise<AttachmentUpload[]> {
  return Promise.all(
    attachments.map(async (attachment): Promise<AttachmentUpload> => {
      const data =
        'data' in attachment
          ? attachment.data
          : await new File(Paths.document, attachment.path).base64();
      return attachment.kind === 'file'
        ? { kind: 'file', mediaType: attachment.mediaType, fileName: attachment.fileName, data }
        : { kind: 'image', mediaType: attachment.mediaType, data };
    }),
  );
}

/** Where the panel shows a waiting attachment from. */
export function outboxAttachmentShown(attachment: OutboxAttachment): {
  uri?: string;
  data?: string;
} {
  return 'data' in attachment
    ? { data: attachment.data }
    : { uri: new File(Paths.document, attachment.path).uri };
}

/** Deletes what an entry kept. Best effort: a leftover file only costs space. */
export function dropOutboxAttachments(requestId: string): void {
  if (Platform.OS === 'web') return;
  try {
    const folder = folderOf(requestId);
    if (folder.exists) folder.delete();
  } catch {
    // Nothing the user can do about it, and the message itself is settled.
  }
}

/**
 * Deletes the folders no entry names: left behind when the app was stopped between
 * writing a message's files and storing its entry. `keep` holds every id that may
 * still own files, including messages being written right now.
 */
export function sweepOutboxAttachments(keep: ReadonlySet<string>): void {
  if (Platform.OS === 'web') return;
  try {
    const root = new Directory(Paths.document, FOLDER);
    if (!root.exists) return;
    for (const item of root.list())
      if (item instanceof Directory && !keep.has(item.name)) item.delete();
  } catch {
    // A sweep that fails only leaves the space taken until the next one.
  }
}

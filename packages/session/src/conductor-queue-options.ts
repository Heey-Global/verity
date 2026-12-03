import type { Attachment, AttachmentUpload } from '@verity/events';
import type { QueuedTurnOpts } from '@verity/store';
import type { TurnOptions } from './conductor.js';
import type { ConductorDeps } from './conductor-deps.js';

/** Who a prompt came from: a linked peer session, and/or the local user the turn
 * runs for (ADR 0023 §2). Both are durable provenance on the `prompt` event, set
 * by the server and never taken from a request body. */
export interface PromptOrigin {
  origin?: 'secret-approval';
  peer?: { sessionId: string; projectId: string; label: string; message: string };
  initiatedBy?: { userId: string };
}

export interface QueuedConductorTurn extends PromptOrigin {
  /** Durable queue row id. Undefined for prompts already persisted in the event log. */
  id?: string;
  prompt: string;
  opts: TurnOptions;
  displayPrompt?: string;
  /** Stored attachment refs used by queue-status consumers for lightweight previews. */
  displayAttachments?: Attachment[];
  /** True when recovery is replaying a tail prompt event and must not append it again. */
  promptAlreadyPersisted?: boolean;
  /** Auto-resume replays already spent on this turn. Travels WITH the turn: every
   * failed attempt appends events, so anchoring the budget on an event seq would
   * hand each replay a fresh one and loop forever. */
  autoResumeCount?: number;
  /** Original turn cancellation, retained until an auto-resume leaves the queue. */
  autoResumeSignal?: AbortSignal;
}

// Omit unset provenance from persisted events.
export function originFields(origin: PromptOrigin): PromptOrigin {
  return {
    ...(origin.origin ? { origin: origin.origin } : {}),
    ...(origin.peer ? { peer: origin.peer } : {}),
    ...(origin.initiatedBy ? { initiatedBy: origin.initiatedBy } : {}),
  };
}

/**
 * Persist each uploaded image content-addressed in the store and return the
 * `prompt`-event references (id = the SHA-256 hash). Returns `undefined` for a
 * turn with no attachments. The heavy base64 is stored once here, NOT inlined
 * into the event — so opening a session never transfers the image backlog.
 */
export async function storeAttachments(
  store: Pick<ConductorDeps['store'], 'putAttachment'>,

  uploads?: readonly AttachmentUpload[],
): Promise<Attachment[] | undefined> {
  if (!uploads || uploads.length === 0) return undefined;
  return Promise.all(
    uploads.map(async (u): Promise<Attachment> => {
      const id = await store.putAttachment(u.mediaType, u.data);
      // Carry `fileName` for file attachments so the transcript can label them and a
      // rehydrated queued turn can re-materialize them under the right name.
      return u.kind === 'file'
        ? { kind: 'file', mediaType: u.mediaType, fileName: u.fileName, id }
        : { kind: 'image', mediaType: u.mediaType, id };
    }),
  );
}

/**
 * Serialize a turn's options for the durable queue (issue #80): copy the scalar
 * options verbatim and replace the heavy raw `attachments` uploads with their
 * content-addressed references (stored once in the blob table), so a queued
 * screenshot survives a restart without bloating the row. The inverse of
 * {@link toRuntimeOpts}.
 */
export async function toStorableOpts(
  store: Pick<ConductorDeps['store'], 'putAttachment'>,

  opts: TurnOptions,
  displayPrompt?: string,
  origin: PromptOrigin = {},
): Promise<QueuedTurnOpts> {
  const attachments = await storeAttachments(store, opts.attachments);
  return {
    ...(opts.permissionMode !== undefined ? { permissionMode: opts.permissionMode } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.allowedTools !== undefined ? { allowedTools: [...opts.allowedTools] } : {}),
    ...(opts.disallowedTools !== undefined ? { disallowedTools: [...opts.disallowedTools] } : {}),
    ...(attachments !== undefined ? { attachments } : {}),
    ...(displayPrompt !== undefined ? { displayPrompt } : {}),
    ...originFields(origin),
  };
}

/**
 * Rehydrate a {@link QueuedTurnOpts} read back from the durable queue into runtime
 * {@link TurnOptions} (issue #80): the inverse of {@link toStorableOpts}. Each
 * attachment reference is re-read from the content-addressed blob store and
 * re-encoded as a base64 upload so the recovered turn dispatches exactly like a
 * freshly-sent one. A ref whose blob is missing is dropped (the turn still runs).
 */
export async function toRuntimeOpts(
  store: Pick<ConductorDeps['store'], 'getAttachment'>,
  stored: QueuedTurnOpts,
): Promise<TurnOptions> {
  let attachments: AttachmentUpload[] | undefined;
  if (stored.attachments && stored.attachments.length > 0) {
    const uploads: AttachmentUpload[] = [];
    for (const ref of stored.attachments) {
      let data: string | undefined;
      if (ref.id !== undefined) {
        const blob = await store.getAttachment(ref.id);
        if (blob) data = blob.bytes.toString('base64');
      } else if (ref.data !== undefined) {
        data = ref.data;
      }
      if (data === undefined) continue;
      uploads.push(
        ref.kind === 'file'
          ? { kind: 'file', mediaType: ref.mediaType, fileName: ref.fileName, data }
          : { kind: 'image', mediaType: ref.mediaType, data },
      );
    }
    if (uploads.length > 0) attachments = uploads;
  }
  return {
    ...(stored.permissionMode !== undefined ? { permissionMode: stored.permissionMode } : {}),
    ...(stored.timeoutMs !== undefined ? { timeoutMs: stored.timeoutMs } : {}),
    ...(stored.model !== undefined ? { model: stored.model } : {}),
    ...(stored.allowedTools !== undefined ? { allowedTools: stored.allowedTools } : {}),
    ...(stored.disallowedTools !== undefined ? { disallowedTools: stored.disallowedTools } : {}),
    ...(attachments !== undefined ? { attachments } : {}),
  };
}

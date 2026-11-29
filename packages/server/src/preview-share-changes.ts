import type { EventStore, PublicPreviewShareRecord } from '@verity/store';

type ShareStore = Pick<
  EventStore,
  | 'createPublicPreviewShare'
  | 'transitionPublicPreviewShare'
  | 'lockPublicPreviewSharePin'
  | 'getPublicPreviewShare'
>;

/**
 * The writes that can change a project's list of public shares: creation,
 * each state transition (including expiry and revocation) and a PIN lockout.
 * Each one announces the project after it succeeded, so views of the list
 * learn of a change from the announcement instead of by re-reading the list.
 */
export function createPreviewShareChanges(store: ShareStore) {
  const listeners = new Set<(projectId: string) => void>();
  const announce = (projectId: string) => {
    for (const listener of listeners) {
      try {
        listener(projectId);
      } catch {
        /* A listener must not turn a completed write into a failure. */
      }
    }
  };
  return {
    onChange(listener: (projectId: string) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async create(
      ...input: Parameters<EventStore['createPublicPreviewShare']>
    ): Promise<PublicPreviewShareRecord> {
      const share = await store.createPublicPreviewShare(...input);
      announce(share.projectId);
      return share;
    },
    async transition(
      ...input: Parameters<EventStore['transitionPublicPreviewShare']>
    ): Promise<PublicPreviewShareRecord | undefined> {
      const share = await store.transitionPublicPreviewShare(...input);
      if (share) announce(share.projectId);
      return share;
    },
    /** PIN lockout reported by the Uplink. */
    async lockPin(shareId: string): Promise<void> {
      await store.lockPublicPreviewSharePin(shareId);
      // The lockout is recorded; a failed lookup only costs the announcement.
      const share = await store.getPublicPreviewShare(shareId).catch(() => undefined);
      if (share) announce(share.projectId);
    },
  };
}

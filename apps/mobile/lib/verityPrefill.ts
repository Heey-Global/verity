import type { AttachmentUpload } from '@verity/mobile';

/**
 * Opens Verity's panel with words and files already in the composer, for a
 * screen that hands something to Verity (the support report). Nothing is sent:
 * the person reads it in the panel and taps send.
 */
export interface VerityPrefill {
  text: string;
  attachments: AttachmentUpload[];
}

let pending: VerityPrefill | null = null;
const listeners = new Set<() => void>();

/**
 * False when nothing can show Verity's panel (no panel is mounted, as in demo
 * mode); the prefill is then dropped, so it cannot surface later in an
 * unrelated conversation.
 */
export function openVerityWith(prefill: VerityPrefill): boolean {
  if (listeners.size === 0) return false;
  pending = prefill;
  for (const listener of [...listeners]) listener();
  return true;
}

/** The panel takes the prefill once: when it opens, or at once if already open. */
export function takeVerityPrefill(): VerityPrefill | null {
  const taken = pending;
  pending = null;
  return taken;
}

export function subscribeVerityPrefill(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    // Nobody left to show it; kept, it would surface in a later conversation.
    if (listeners.size === 0) pending = null;
  };
}

/** UTF-8 text as base64 without a data: prefix, the way attachments travel. */
export function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(binary);
}

import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { createVerityClient, subscribeVerityBaseUrl } from '../../lib/client';
import { Text } from '../ui';

type PreviewDocument = { attachment: string; sessionId: string; html: string | null };

/** Total UTF-16 length of the documents kept, about 8 MiB of text. */
export const PREVIEW_CACHE_LIMIT = 4 * 1024 * 1024;
// Attachments are content-addressed, so a loaded preview never changes. Keeping
// the recent ones lets a swipe back show a screen without loading it again.
// Insertion order is the recency order: a hit moves its entry to the end.
const previews = new Map<string, string>();
let previewLength = 0;
// Bumped on every clear, so a fetch begun before it cannot refill the cache.
let previewGeneration = 0;

function cachedPreview(key: string): string | undefined {
  const html = previews.get(key);
  if (html !== undefined) {
    previews.delete(key);
    previews.set(key, html);
  }
  return html;
}

// A kept preview skips the server's per-session check, so it must not outlive the
// endpoint and pairing it was loaded through: switching servers or unpairing
// changes the endpoint and empties the cache. Subscribed on first use, so merely
// importing the review costs nothing.
let watchingEndpoint = false;

/** Called before a load starts, so an endpoint change during it is seen. */
function watchEndpoint(): void {
  if (watchingEndpoint) return;
  watchingEndpoint = true;
  subscribeVerityBaseUrl(clearMockupPreviewCache);
}

function rememberPreview(key: string, html: string): void {
  if (html.length > PREVIEW_CACHE_LIMIT) return;
  const before = previews.get(key);
  if (before !== undefined) previewLength -= before.length;
  previews.delete(key);
  previews.set(key, html);
  previewLength += html.length;
  for (const [oldest, old] of previews) {
    if (previewLength <= PREVIEW_CACHE_LIMIT) break;
    previews.delete(oldest);
    previewLength -= old.length;
  }
}

/** Forget every kept preview. */
export function clearMockupPreviewCache(): void {
  previews.clear();
  previewLength = 0;
  previewGeneration++;
}

export function useMockupPreviewDocument(sessionId: string, attachment: string) {
  // The key carries the session: a preview is authorized per session.
  const key = `${sessionId}\u0000${attachment}`;
  const [document, setDocument] = useState<PreviewDocument | undefined>(() => {
    const html = cachedPreview(key);
    return html === undefined ? undefined : { sessionId, attachment, html };
  });
  useEffect(() => {
    const hit = cachedPreview(key);
    if (hit !== undefined) {
      setDocument({ sessionId, attachment, html: hit });
      return;
    }
    watchEndpoint();
    const controller = new AbortController();
    const generation = previewGeneration;
    const client = createVerityClient();
    void (
      client?.getMockupPreviewDocument(sessionId, attachment, controller.signal) ??
      Promise.resolve(null)
    ).then(
      (html) => {
        if (typeof html === 'string' && generation === previewGeneration)
          rememberPreview(key, html);
        if (!controller.signal.aborted) setDocument({ sessionId, attachment, html });
      },
      () => {
        if (!controller.signal.aborted) setDocument({ sessionId, attachment, html: null });
      },
    );
    return () => controller.abort();
  }, [attachment, key, sessionId]);

  return {
    html:
      document?.sessionId === sessionId && document.attachment === attachment
        ? document.html
        : undefined,
    onError: () => setDocument({ sessionId, attachment, html: null }),
  };
}

export function MockupPreviewStatus({ loading }: { loading: boolean }) {
  return (
    <View style={styles.message}>
      <Text tone="muted">{loading ? 'Loading mockup…' : 'The mockup could not be loaded.'}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  message: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: theme.spacing.md },
}));

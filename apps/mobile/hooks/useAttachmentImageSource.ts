import { File as FsFile, Paths } from 'expo-file-system';
import type { ImageSource } from 'expo-image';
import { useEffect, useMemo, useRef, useState } from 'react';

import { getAuthToken } from '../lib/authToken';
import { getVerityBaseUrl } from '../lib/client';
import { downloadPinnedFile } from '../lib/pinnedTransport';
import { getServerProfile } from '../lib/serverProfile';
import { prepareStoredImages, storedImage, storedImageGeneration } from '../lib/storedImages';

// Resolve an attachment to a renderable URI: a stored ref (id) → the server's
// content-addressed endpoint (expo-image lazy-fetches + disk-caches it); a pending
// upload or a legacy inline attachment (data) → a data URI; a copy kept on this
// device while it waits to be sent (uri) → that file.
function attachmentSource(a: {
  id?: string;
  data?: string;
  uri?: string;
  mediaType: string;
}): ImageSource | undefined {
  if (a.uri !== undefined) return { uri: a.uri };
  const baseUrl = getVerityBaseUrl();
  if (a.id !== undefined && baseUrl !== null) {
    const token = getAuthToken(baseUrl);
    return {
      uri: `${baseUrl}/attachments/${a.id}`,
      ...(token !== null && token.length > 0
        ? { headers: { authorization: `Bearer ${token}` } }
        : {}),
    };
  }
  if (a.data !== undefined) return { uri: `data:${a.mediaType};base64,${a.data}` };
  return undefined;
}

/** A stored attachment's URL ends in the SHA-256 of its bytes. */
const CONTENT_ADDRESSED = /\/attachments\/([a-f0-9]{64})$/u;

/** Downloads of content-addressed images under way, by the file they fill, so
 * views showing the same image at once share one download. */
const pendingImages = new Map<string, Promise<string>>();

/** Resolve stored images through the same native public-key-pinned downloader as
 * API requests. Passing their HTTPS URL directly to expo-image would use its own
 * URLSession and therefore reject the installer's self-signed certificate. */
export function useAttachmentImageSource(
  a: {
    id?: string;
    data?: string;
    uri?: string;
    mediaType: string;
  },
  onError?: () => void,
): ImageSource | undefined {
  const immediate = useMemo(() => attachmentSource(a), [a.data, a.id, a.uri, a.mediaType]);
  return usePinnedImageSource(immediate, a.id, onError);
}

/** Load a server-hosted image source (`immediate`) through the pinned downloader
 * when the active endpoint is a TLS-pinned direct connection; otherwise hand it to
 * expo-image as-is. `cacheKey` names the downloaded copy; without one, `immediate`
 * is not a server URL (e.g. inline base64) and is returned unchanged. */
export function usePinnedImageSource(
  immediate: ImageSource | undefined,
  cacheKey: string | undefined,
  onError?: () => void,
): ImageSource | undefined {
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const [source, setSource] = useState<ImageSource | undefined>(
    cacheKey === undefined ? immediate : undefined,
  );
  useEffect(() => {
    if (cacheKey === undefined || !/^https?:\/\//.test(immediate?.uri ?? '')) {
      setSource(immediate);
      return;
    }
    const baseUrl = getVerityBaseUrl();
    const endpoint = getServerProfile()?.endpoints.find(({ url }) => url === baseUrl);
    if (
      baseUrl === null ||
      endpoint?.transport !== 'direct' ||
      endpoint.tlsPin === undefined ||
      // The bearer and pin belong to the active endpoint only; a source built for
      // another origin (e.g. before a LAN/remote switch) keeps its own loader.
      !immediate!.uri!.startsWith(`${baseUrl}/`)
    ) {
      setSource(immediate);
      return;
    }
    let active = true;
    let cachedUri: string | undefined;
    // A content-addressed image is downloaded once and kept: every later view
    // of it, after scrolling or reopening a session, reads the stored copy.
    // Each view used to download it again and delete it when it left.
    const hash = CONTENT_ADDRESSED.exec(immediate!.uri!)?.[1];
    if (hash !== undefined) {
      const stored = storedImage(baseUrl, hash);
      if (stored.exists) {
        setSource({ uri: stored.uri });
        return;
      }
      const generation = storedImageGeneration(baseUrl);
      const pendingKey = `${stored.uri}#${String(generation)}`;
      let download = pendingImages.get(pendingKey);
      if (download === undefined) {
        prepareStoredImages(baseUrl);
        const partial = new FsFile(
          Paths.cache,
          'verity-attachments',
          `${hash}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        );
        const token = getAuthToken(baseUrl);
        download = downloadPinnedFile({
          url: immediate!.uri!,
          destination: partial.uri,
          tlsPin: endpoint.tlsPin,
          useRemote: true,
          ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
        })
          // Only a complete download takes the stored name.
          .then(async (uri) => {
            const file = new FsFile(uri);
            // The server's images were forgotten while this ran: keep nothing.
            if (storedImageGeneration(baseUrl) !== generation) {
              file.delete();
              throw new Error('Stored images of this server were forgotten.');
            }
            if (stored.exists) file.delete();
            else await file.move(stored);
            return stored.uri;
          })
          .catch((error: unknown) => {
            try {
              if (partial.exists) partial.delete();
            } catch {
              // Best effort cache cleanup.
            }
            throw error;
          })
          .finally(() => pendingImages.delete(pendingKey));
        pendingImages.set(pendingKey, download);
      }
      download
        .then((uri) => {
          if (active) setSource({ uri });
        })
        .catch(() => {
          if (!active) return;
          setSource(undefined);
          onErrorRef.current?.();
        });
      return () => {
        active = false;
      };
    }
    const destination = new FsFile(
      Paths.cache,
      'verity-attachments',
      `${cacheKey.replace(/[^A-Za-z0-9._-]/g, '_').slice(-80)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    );
    // Read the bearer now rather than trusting the memoized source's header: a
    // biometric unlock or token rotation can land after the source was built.
    const token = getAuthToken(baseUrl);
    void downloadPinnedFile({
      url: immediate!.uri!,
      destination: destination.uri,
      tlsPin: endpoint.tlsPin,
      useRemote: true,
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    })
      .then((uri) => {
        if (active) {
          cachedUri = uri;
          setSource({ uri });
        } else {
          try {
            new FsFile(uri).delete();
          } catch {
            // Best effort cache cleanup.
          }
        }
      })
      .catch(() => {
        if (!active) return;
        setSource(undefined);
        onErrorRef.current?.();
      });
    return () => {
      active = false;
      if (cachedUri) {
        try {
          new FsFile(cachedUri).delete();
        } catch {
          // Best effort cache cleanup.
        }
      }
    };
  }, [cacheKey, immediate]);
  return source;
}

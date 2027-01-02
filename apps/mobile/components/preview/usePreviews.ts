import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  previewItems,
  type LocalPreviewShare,
  type ManagedDevServer,
  type PublicPreviewShare,
  type SessionDevServer,
  type SessionPreview,
  type VerityClient,
} from '@verity/mobile';

import { subscribeLiveRefresh } from '../../lib/liveConnection';

export type PublicSharing = 'available' | 'premium-required' | 'unavailable' | 'disabled';

export interface PreviewState {
  shown: readonly SessionPreview[] | null;
  servers: readonly ManagedDevServer[];
  links: readonly PublicPreviewShare[];
  localShares: readonly LocalPreviewShare[];
}

const EMPTY: PreviewState = { shown: [], servers: [], links: [], localShares: [] };

/** What a session has to look at, kept current while `enabled`. */
export function usePreviews({
  client,
  sessionId,
  projectId,
  detected,
  enabled,
}: {
  client: VerityClient;
  sessionId: string;
  projectId: string | null | undefined;
  detected: readonly SessionDevServer[] | undefined;
  enabled: boolean;
}) {
  const [state, setState] = useState<PreviewState>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [publicSharing, setPublicSharing] = useState<PublicSharing>('unavailable');
  const scope = useRef(0);

  // Each list stands alone: an Uplink that is down must not hide what the agent built.
  const read = useCallback(async (): Promise<PreviewState> => {
    const current = scope.current;
    const keep = <T>(work: Promise<T>): Promise<T | undefined> => work.catch(() => undefined);
    const [shown, servers, links, localShares] = await Promise.all([
      keep(client.listSessionPreviews(sessionId)),
      keep(client.listManagedDevServers(sessionId)),
      projectId ? keep(client.listPublicPreviewShares(projectId)) : undefined,
      keep(client.listSessionLocalPreviewShares(sessionId)),
    ]);
    return new Promise((resolve) => {
      setState((before) => {
        const next =
          scope.current !== current
            ? before
            : {
                shown: shown === undefined ? before.shown : shown,
                servers: servers === undefined ? before.servers : (servers ?? []),
                links: links ?? before.links,
                localShares: localShares ?? before.localShares,
              };
        resolve(next);
        return next;
      });
      if (scope.current === current) setLoaded(true);
    });
  }, [client, projectId, sessionId]);

  useEffect(() => {
    scope.current += 1;
    setState(EMPTY);
    setLoaded(false);
  }, [client, sessionId]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void client
      .getPreviewCapabilities()
      .then((value) => {
        if (active) setPublicSharing(value.publicSharing);
      })
      .catch(() => undefined);
    void read();
    const id = encodeURIComponent(sessionId);
    const paths = [
      `/sessions/${id}/previews`,
      `/sessions/${id}/managed-dev-servers`,
      `/sessions/${id}/local-shares`,
      ...(projectId ? [`/projects/${encodeURIComponent(projectId)}/public-shares`] : []),
    ];
    const detach = subscribeLiveRefresh(
      client,
      () => void read(),
      (candidate) => paths.includes(candidate.split('?')[0]!),
      paths.map((path) => ({ path })),
    );
    return () => {
      active = false;
      detach();
    };
  }, [client, enabled, projectId, read, sessionId]);

  // A server that appeared or went changes what the lists say before they announce it.
  const seen = useRef(detected);
  useEffect(() => {
    if (seen.current === detected) return;
    seen.current = detected;
    if (enabled) void read();
  }, [detected, enabled, read]);

  const items = useMemo(
    () => previewItems({ sessionId, detected: detected ?? [], ...state }),
    [detected, sessionId, state],
  );
  return { items, state, loaded, publicSharing, refresh: read };
}

export type Previews = ReturnType<typeof usePreviews>;

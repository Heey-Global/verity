// The server's backup status for the backup screens: read on focus, and polled
// only while something on the server is moving (a capture or a restore test) or
// the caller asks to watch it.
import { VerityApiError, type BackupStatus, type VerityClient } from '@verity/mobile';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { probeRunning } from './backupText';

const POLL_MS = 3000;
const IDLE_POLL_MS = 15000;

export type BackupStatusState =
  | { kind: 'loading' }
  | { kind: 'ready'; status: BackupStatus; stale?: boolean }
  | { kind: 'error'; message: string };

export function useBackupStatus(
  client: VerityClient,
  { poll = false, watchManual = false }: { poll?: boolean; watchManual?: boolean } = {},
): {
  state: BackupStatusState;
  reload: () => Promise<void>;
} {
  const [state, setState] = useState<BackupStatusState>({ kind: 'loading' });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A pre-start GET can resolve after the first refresh of a manual capture.
  const revision = useRef(0);
  const pending = useRef(false);
  const reload = useCallback(async () => {
    const request = ++revision.current;
    pending.current = true;
    try {
      const status = await client.getBackupStatus();
      if (mounted.current && request === revision.current) setState({ kind: 'ready', status });
    } catch (error) {
      if (!mounted.current || request !== revision.current) return;
      const denied = error instanceof VerityApiError && error.status === 403;
      // One failed poll keeps the last good status (and the polling) in place.
      setState((previous) =>
        previous.kind === 'ready' && !denied
          ? { ...previous, stale: true }
          : {
              kind: 'error',
              message: denied
                ? 'Only administrators can manage backups.'
                : 'Could not load the backup status.',
            },
      );
    } finally {
      if (request === revision.current) pending.current = false;
    }
  }, [client]);
  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );
  const moving =
    poll ||
    (state.kind === 'ready' &&
      state.status.available &&
      (state.status.capturing === true ||
        probeRunning(state.status.probe) ||
        state.status.remote?.uploading != null));
  const watch =
    watchManual &&
    state.kind === 'ready' &&
    state.status.available &&
    state.status.configured &&
    state.status.manual !== undefined;
  useFocusEffect(
    useCallback(() => {
      if (!moving && !watch) return;
      const timer = setInterval(
        () => {
          if (!pending.current) void reload();
        },
        moving ? POLL_MS : IDLE_POLL_MS,
      );
      return () => clearInterval(timer);
    }, [moving, watch, reload]),
  );
  return { state, reload };
}

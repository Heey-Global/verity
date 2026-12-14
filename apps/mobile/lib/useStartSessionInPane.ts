import { isServerSecretSealedError, type VerityClient } from '@verity/mobile';
import { router } from 'expo-router';
import { useCallback } from 'react';

import { newSessionId, registerPendingSession } from './pendingSessions';
import { createSessionConfirmingWarnings } from './startSession';

/**
 * Starts a session inline for a project (wide layout): preselects it into the right
 * pane and lets the create finish in the background — no full-screen /new takeover,
 * and no spinner while the worktree is provisioned. The pane's chat is live from
 * this frame; the session model holds its stream and any typed turn until the
 * session exists (see `pendingSessions`), and reports it in place if the create
 * fails. Mirrors new.tsx, which does the same for the phone layout.
 *
 * Like opening a session, a new one first gives up a QA page or file covering the
 * pane — and nothing is created when the person keeps unsaved edits there.
 */
export function useStartSessionInPane({
  client,
  pane,
  onCreated,
  onSelect,
}: {
  client: VerityClient;
  pane: { afterDiscard: (action: () => void) => void; close: () => void };
  /** The server has the session; the sidebar can list it now. */
  onCreated: () => void;
  /** Selects the minted id before the create resolves. */
  onSelect: (sessionId: string) => void;
}): (projectId: string) => void {
  const { afterDiscard, close } = pane;
  return useCallback(
    (projectId: string) =>
      afterDiscard(() => {
        const sessionId = newSessionId();
        registerPendingSession(
          sessionId,
          (async () => {
            try {
              await createSessionConfirmingWarnings(client, { sessionId, projectId });
            } catch (caught) {
              if (isServerSecretSealedError(caught)) {
                router.push({
                  pathname: '/unlock-device',
                  params: { returnTo: '/', serverSecret: '1' },
                });
              }
              throw caught;
            }
            onCreated();
          })(),
        );
        close();
        onSelect(sessionId);
      }),
    [afterDiscard, client, close, onCreated, onSelect],
  );
}

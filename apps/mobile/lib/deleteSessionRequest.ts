import { sessionLabel, VerityApiError, type SessionSummary } from '@verity/mobile';
import { Alert } from 'react-native';

import type { ConfirmRequest } from '../components/ui';

/**
 * The confirmation for deleting a session, the same wherever it is asked.
 * Deleting means done, not worthless: a project session is offered for its
 * Wiki by default. Its conversation is then kept until Verity has read it for
 * the Wiki; nothing is copied into the project's knowledge. A session outside
 * a project has no Wiki, so it is not asked.
 */
export function deleteSessionRequest(
  session: { label: string; projectId: string | null; automation?: boolean },
  onDelete: (options: { wiki: boolean }) => void | Promise<void>,
  /** Asked right after closing another sheet (settings, rename). */
  afterSheet = false,
): ConfirmRequest {
  return {
    title: 'Delete session?',
    // The history goes; only the switch, where offered, keeps the conversation
    // for a while, and says so itself.
    message: `This deletes "${session.label}" with its history${session.automation ? ', its automation,' : ''} and worktree. This can't be undone.`,
    ...(afterSheet ? { afterSheet } : {}),
    confirmLabel: 'Delete',
    destructive: true,
    ...(session.projectId
      ? {
          option: {
            title: 'Use for the Wiki',
            subtitle: 'Its conversation is kept only until Verity has reviewed it for the Wiki',
            initial: true,
          },
        }
      : {}),
    onConfirm: (wiki) => onDelete({ wiki: Boolean(session.projectId) && wiki }),
  };
}

/** The same confirmation for a listed session, from Home's rename sheet or a
 *  row's swipe or context menu. Deleting drops history and the worktree; a
 *  running session that would not stop is offered a forced delete. */
export function deleteSummaryRequest(
  session: SessionSummary,
  remove: (sessionId: string, opts?: { force?: boolean; wiki?: boolean }) => Promise<void>,
  afterSheet = false,
) {
  const deleteSession = (wiki: boolean, force = false) => {
    void remove(session.sessionId, { force, wiki }).catch((error: unknown) => {
      if (error instanceof VerityApiError && error.status === 409 && !force) {
        Alert.alert(
          'Session is still running',
          `Verity could not stop "${sessionLabel(session)}" automatically. Delete it anyway? This permanently removes its history and worktree.`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Delete anyway',
              style: 'destructive',
              onPress: () => deleteSession(wiki, true),
            },
          ],
        );
        return;
      }
      Alert.alert(
        'Could not delete session',
        error instanceof Error ? error.message : 'Please try again.',
      );
    });
  };
  return deleteSessionRequest(
    {
      label: sessionLabel(session),
      projectId: session.projectId ?? null,
      automation: Boolean(session.automation),
    },
    ({ wiki }) => deleteSession(wiki),
    afterSheet,
  );
}

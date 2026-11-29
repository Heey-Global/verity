import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';

import { followMove, type KnowledgePane } from '../components/knowledge/KnowledgePane';
import type { KnowledgeScope } from '../components/knowledge/knowledgeScope';

/**
 * What the wide layout's right column shows over the selected session: a
 * knowledge file or a project's QA. The session stays mounted underneath, so
 * closing either shows it unchanged. A file with unsaved edits asks before
 * anything replaces it, as its own close does.
 */
export function useWidePane(selectedId: string | null, setSelectedId: (id: string | null) => void) {
  const [knowledgeFile, setKnowledgeFile] = useState<{
    scope: KnowledgeScope;
    file: string;
  } | null>(null);
  const [qaProjectId, setQAProjectId] = useState<string | null>(null);
  const dirty = useRef(false);
  const close = useCallback(() => {
    setKnowledgeFile(null);
    setQAProjectId(null);
  }, []);
  const afterDiscard = useCallback((action: () => void) => {
    if (!dirty.current) {
      action();
      return;
    }
    Alert.alert('Discard changes?', 'Your edits to this file are not saved.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Discard',
        style: 'destructive',
        onPress: () => {
          dirty.current = false;
          action();
        },
      },
    ]);
  }, []);
  const pane = useMemo<KnowledgePane>(
    () => ({
      openFile: (scope, file) =>
        afterDiscard(() => {
          setQAProjectId(null);
          setKnowledgeFile({ scope, file });
        }),
      moved: (scope, from, to) =>
        setKnowledgeFile((current) => followMove(current, scope, from, to)),
      openQA: (projectId) =>
        afterDiscard(() => {
          setKnowledgeFile(null);
          setQAProjectId(projectId);
        }),
      qaProjectId,
      closeQA: () => setQAProjectId(null),
    }),
    [afterDiscard, qaProjectId],
  );
  // Any other way to a session (a deep link, a move, a deletion) as well —
  // unless the file has unsaved edits, which then stay in front to be saved.
  useEffect(() => {
    if (!dirty.current) close();
  }, [selectedId, close]);
  // Choosing a session — from the list, Home or a project page — means reading it,
  // even when it is the one already selected under the file.
  const selectSession = useCallback(
    (sessionId: string | null) =>
      afterDiscard(() => {
        close();
        setSelectedId(sessionId);
      }),
    [afterDiscard, close, setSelectedId],
  );
  const setDirty = useCallback((value: boolean) => {
    dirty.current = value;
  }, []);
  return useMemo(
    () => ({
      pane,
      knowledgeFile,
      qaProjectId,
      covered: knowledgeFile !== null || qaProjectId !== null,
      close,
      afterDiscard,
      selectSession,
      setDirty,
    }),
    [pane, knowledgeFile, qaProjectId, close, afterDiscard, selectSession, setDirty],
  );
}

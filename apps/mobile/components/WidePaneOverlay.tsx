import type { VerityClient } from '@verity/mobile';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { KnowledgeFileView } from './knowledge/KnowledgeFileView';
import type { KnowledgeScope } from './knowledge/knowledgeScope';
import { ProjectQAPane } from './project/ProjectQAView';

/**
 * What the wide layout's right column shows over the session: a knowledge file
 * or a project's QA. The session stays mounted underneath, so closing either
 * shows it unchanged.
 */
export function WidePaneOverlay({
  client,
  knowledgeFile,
  qaProjectId,
  onClose,
  onDirtyChange,
  onOpenSession,
}: {
  client: VerityClient;
  knowledgeFile: { scope: KnowledgeScope; file: string } | null;
  qaProjectId: string | null;
  onClose: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onOpenSession: (sessionId: string) => void;
}) {
  if (!knowledgeFile && !qaProjectId) return null;
  return (
    <View style={styles.overlay}>
      {knowledgeFile ? (
        <KnowledgeFileView
          key={JSON.stringify([knowledgeFile.scope, knowledgeFile.file])}
          client={client}
          scope={knowledgeFile.scope}
          file={knowledgeFile.file}
          chrome="pane"
          onClose={onClose}
          onDirtyChange={onDirtyChange}
        />
      ) : qaProjectId ? (
        <ProjectQAPane
          key={qaProjectId}
          client={client}
          projectId={qaProjectId}
          onClose={onClose}
          onOpenSession={onOpenSession}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 1 },
});

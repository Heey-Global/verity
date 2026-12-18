import { useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';

import { KnowledgeScreen } from '../../../components/knowledge/KnowledgeBrowser';
import type { KnowledgeScope } from '../../../components/knowledge/knowledgeScope';
import { createVerityClient } from '../../../lib/client';
import { useProjectAccess } from '../../../lib/useProjectAccess';
import { projectIdParam } from '../../../lib/useProjectDetail';

export default function ProjectKnowledgeScreen() {
  const { id, folder, file, path, proposal, conflict, edit } = useLocalSearchParams<{
    id: string | string[];
    folder?: string;
    file?: string;
    path?: string;
    proposal?: string;
    conflict?: string;
    edit?: string;
  }>();
  const projectId = projectIdParam(id);
  const client = useMemo(() => createVerityClient(), []);
  // Changing knowledge needs manage; until the project says so it is only read.
  const readOnly = useProjectAccess(client, projectId)?.manage !== true;
  const scope = useMemo<KnowledgeScope>(
    () => ({ kind: 'project', projectId, readOnly }),
    [projectId, readOnly],
  );
  // `path` is what links before folder/file named a file; it still opens it.
  return (
    <KnowledgeScreen
      scope={scope}
      folder={folder}
      file={file ?? path}
      edit={edit === '1'}
      proposal={proposal}
      conflict={conflict}
    />
  );
}

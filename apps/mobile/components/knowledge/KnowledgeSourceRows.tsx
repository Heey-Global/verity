import type { AnswerKnowledgeSource } from '@verity/mobile';

import { Group, Row } from '../ui';
import { pushKnowledge } from './knowledgeScope';

const KIND_LABEL: Record<AnswerKnowledgeSource['kind'], string> = {
  page: 'Wiki',
  decision: 'Decision',
  source: 'Source',
};

/** Opens a cited page in the project's knowledge, or in shared knowledge. */
export function openKnowledgeSource(source: Pick<AnswerKnowledgeSource, 'projectId' | 'path'>) {
  pushKnowledge(
    source.projectId === null
      ? { kind: 'shared' }
      : { kind: 'project', projectId: source.projectId },
    { file: source.path },
  );
}

/**
 * The project knowledge an answer rests on, one row per page; a tap opens it.
 * `projectName` names a project when the caller knows it; shared pages say so.
 */
export function KnowledgeSourceRows({
  sources,
  projectName,
  onOpen = openKnowledgeSource,
}: {
  sources: readonly AnswerKnowledgeSource[];
  projectName?: (projectId: string) => string | undefined;
  onOpen?: (source: AnswerKnowledgeSource) => void;
}) {
  if (sources.length === 0) return null;
  return (
    <Group>
      {sources.map((source) => {
        const where = source.projectId === null ? 'Shared' : projectName?.(source.projectId);
        return (
          <Row
            key={`${source.projectId ?? ''}/${source.path}`}
            leading={{
              icon:
                source.kind === 'decision'
                  ? 'check-square'
                  : source.kind === 'source'
                    ? 'paperclip'
                    : 'book-open',
            }}
            title={source.title}
            subtitle={where ? `${KIND_LABEL[source.kind]} · ${where}` : KIND_LABEL[source.kind]}
            navigates
            accessibilityLabel={`Open source ${source.title}`}
            onPress={() => onOpen(source)}
          />
        );
      })}
    </Group>
  );
}

import type { ToolCall } from '../happy/message.js';
import { unwrapToolResult as unwrap } from './toolResult.js';

export interface WikiProposalToolView {
  proposalId: string;
  projectId: string;
  title: string;
  pages: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * A Wiki change an agent proposed in chat, from the confirmed tool result: the
 * chat shows it as a card that opens the review. Maintenance runs and calls
 * that proposed nothing new are not shown.
 */
export function wikiProposalToolView(tool: ToolCall): WikiProposalToolView | undefined {
  if (tool.state !== 'completed') return undefined;
  const input = (tool.input ?? {}) as Record<string, unknown>;
  const focused = /(?:^|__)verity_wiki_propose$/u.test(tool.name);
  const legacy = /(?:^|__)verity_knowledge$/u.test(tool.name) && input.operation === 'propose_wiki';
  if ((!focused && !legacy) || input.mode !== 'inline') return undefined;
  const result = unwrap(tool.result);
  if (
    !result ||
    typeof result.proposalId !== 'string' ||
    !UUID.test(result.proposalId) ||
    typeof result.projectId !== 'string' ||
    !result.projectId ||
    result.status !== 'awaiting_review'
  )
    return undefined;
  const pages = Array.isArray(result.proposed) ? result.proposed.length : 0;
  return {
    proposalId: result.proposalId,
    projectId: result.projectId,
    title: typeof input.title === 'string' && input.title.trim() ? input.title.trim() : 'Wiki',
    pages,
  };
}

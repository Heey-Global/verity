import type { VerityClient } from '@verity/mobile';

import { useWikiCatalog } from './useWikiCatalog';
import { useWikiProposals } from './useWikiProposals';

/**
 * How many Wiki proposals with pending pages and edit conflicts wait for a
 * decision: the same items the Wiki's To review lists, counted where the Wiki
 * is entered. Zero while either cannot be read.
 */
export function useWikiToReview(client: VerityClient, projectId: string): number {
  const proposals = useWikiProposals(client, projectId) ?? [];
  const { catalog } = useWikiCatalog(client, projectId);
  const pending = proposals.filter((proposal) =>
    proposal.changes.some((change) => change.status === 'pending'),
  ).length;
  const conflicts = (catalog?.review ?? []).filter((item) => item.kind === 'edit_conflict').length;
  return pending + conflicts;
}

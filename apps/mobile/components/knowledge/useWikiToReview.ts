import type { VerityClient } from '@verity/mobile';

import { useWikiCatalog } from './useWikiCatalog';
import { useWikiProposals } from './useWikiProposals';

/**
 * How many items the Wiki's To review lists (proposals with pending pages, edit
 * conflicts, broken links), counted where the Wiki is entered, so both numbers
 * agree. Zero while either cannot be read.
 */
export function useWikiToReview(client: VerityClient, projectId: string): number {
  const proposals = useWikiProposals(client, projectId) ?? [];
  const { catalog } = useWikiCatalog(client, projectId);
  const pending = proposals.filter((proposal) =>
    proposal.changes.some((change) => change.status === 'pending'),
  ).length;
  return pending + (catalog?.review.length ?? 0);
}

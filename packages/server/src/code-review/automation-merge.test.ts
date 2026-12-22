import { describe, expect, it } from 'vitest';
import { onlyAutomationMoved, type BranchMove } from './automation-merge.js';

const RENOVATE = 29139614;
const DEPENDABOT = 49699333;
const ZERO = '0'.repeat(40);
const sha = (digit: string) => digit.repeat(40);

/** A branch created at `a`, then moved to `b` and `c`, newest first. */
function history(actors: (number | null)[] = [RENOVATE, RENOVATE, RENOVATE]): BranchMove[] {
  return [
    { type: 'force_push', actorId: actors[2]!, before: sha('b'), after: sha('c') },
    { type: 'push', actorId: actors[1]!, before: sha('a'), after: sha('b') },
    { type: 'branch_creation', actorId: actors[0]!, before: ZERO, after: sha('a') },
  ];
}

describe('onlyAutomationMoved', () => {
  it('clears a head only listed automation moved the branch to, since its creation', () => {
    expect(onlyAutomationMoved(history(), sha('c'))).toBe(true);
    expect(onlyAutomationMoved(history([DEPENDABOT, DEPENDABOT, DEPENDABOT]), sha('c'))).toBe(true);
    expect(onlyAutomationMoved(history(), sha('C'))).toBe(true);
  });

  // An agent's push, a workflow's, or a person's "update branch" all count.
  it('holds a branch any other account moved, at any point', () => {
    for (const other of [41898282, 329860992, 1705660, null]) {
      expect(onlyAutomationMoved(history([RENOVATE, other, RENOVATE]), sha('c'))).toBe(false);
      expect(onlyAutomationMoved(history([other, RENOVATE, RENOVATE]), sha('c'))).toBe(false);
      expect(onlyAutomationMoved(history([RENOVATE, RENOVATE, other]), sha('c'))).toBe(false);
    }
  });

  it('holds a head the record does not end at', () => {
    expect(onlyAutomationMoved(history(), sha('b'))).toBe(false);
    expect(onlyAutomationMoved(history(), sha('d'))).toBe(false);
    // The merge is pinned to the head as given; an abbreviation is no proof.
    expect(onlyAutomationMoved(history(), 'cccccccc')).toBe(false);
  });

  it('holds a record with a gap, or one that does not reach the creation', () => {
    const gap = history();
    gap[1] = { ...gap[1]!, after: sha('e') };
    expect(onlyAutomationMoved(gap, sha('c'))).toBe(false);
    expect(onlyAutomationMoved(history().slice(0, 2), sha('c'))).toBe(false);
    expect(onlyAutomationMoved([], sha('c'))).toBe(false);
    for (const type of ['branch_deletion', 'pr_merge', 'merge_queue_merge', 'something_new']) {
      const odd = history();
      odd[1] = { ...odd[1]!, type };
      expect(onlyAutomationMoved(odd, sha('c'))).toBe(false);
    }
  });
});

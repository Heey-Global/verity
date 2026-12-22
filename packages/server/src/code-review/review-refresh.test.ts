import type { SessionRecord } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import { refreshReviewHeads } from './review-refresh.js';

const session = { sessionId: 's 1', worktree: '/w' } as SessionRecord;

describe('refreshReviewHeads', () => {
  const setup = (cached: boolean, found = true) => {
    const deps = {
      getSession: vi.fn(async () => (found ? session : undefined)),
      invalidate: vi.fn(),
      invalidateStatus: vi.fn(() => cached),
      readStatus: vi.fn(async () => null),
    };
    return { deps, refresh: refreshReviewHeads(deps) };
  };

  it('re-reads the branches and the cached status of the session', async () => {
    const { deps, refresh } = setup(true);
    await refresh('s 1');
    expect(deps.invalidate).toHaveBeenCalledWith('/sessions/s%201/branches');
    expect(deps.readStatus).toHaveBeenCalledWith(session);
  });

  it('re-reads the branches even without a cached status', async () => {
    const { deps, refresh } = setup(false);
    await refresh('s 1');
    expect(deps.invalidate).toHaveBeenCalledWith('/sessions/s%201/branches');
    expect(deps.readStatus).not.toHaveBeenCalled();
  });

  it('does nothing for a session that is gone', async () => {
    const { deps, refresh } = setup(true, false);
    await refresh('s 1');
    expect(deps.invalidate).not.toHaveBeenCalled();
  });
});

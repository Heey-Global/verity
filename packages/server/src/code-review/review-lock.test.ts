import type { ProjectRecord } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import { createServerReviewLock, unreviewedHeads } from './review-lock.js';

const docker = {
  waitContainer: vi.fn(),
  containerLogs: vi.fn(),
  ensureVolume: vi.fn(),
  removeVolume: vi.fn(),
} as never;
const config = {
  projectRelayImage: 'relay@sha256:1',
  hostCloneRoot: '/data/workspaces',
  dataVolume: 'verity-data',
  dataVolumeRoot: '/data',
};
const project = { id: 'p', kind: 'github', owner: 'team', repo: 'site' } as ProjectRecord;
const store = (cleared: string[]) => ({
  codeReviews: {
    clearedHeads: vi.fn(
      async (_p: string, _r: string, heads: readonly string[]) =>
        new Set(heads.filter((head) => cleared.includes(head))),
    ),
  },
});

describe('createServerReviewLock', () => {
  it('exists only where this Server can run reviews, and locks only projects it reviews', () => {
    // Without relays every review falls back to the sandbox: locking would only block.
    expect(createServerReviewLock({ ...config, projectRelayImage: '' }, docker)).toBeUndefined();
    expect(createServerReviewLock(config, undefined)).toBeUndefined();
    const lock = createServerReviewLock(config, docker)!;
    expect(lock.applies(project)).toBe(true);
    expect(lock.applies({ ...project, kind: 'local' })).toBe(false);
    // A clone off the data volume cannot be mounted into the review containers.
    expect(
      createServerReviewLock({ ...config, hostCloneRoot: '/elsewhere' }, docker)!.applies(project),
    ).toBe(false);
  });

  it('holds back every head without a cleared receipt unless the Server exempted it', async () => {
    let now = 0;
    const lock = createServerReviewLock(config, docker, () => now)!;
    const receipts = store(['a']);
    expect(await unreviewedHeads(lock, receipts, project, ['a', 'b', 'c'])).toEqual(['b', 'c']);
    lock.exempt('p', 'b');
    expect(await unreviewedHeads(lock, receipts, project, ['a', 'b', 'c'])).toEqual(['c']);
    // An exemption is for its project and head only, and it runs out.
    expect(lock.exempted('other', 'b')).toBe(false);
    now = 24 * 60 * 60_000 + 1;
    expect(lock.exempted('p', 'b')).toBe(false);
    expect(await unreviewedHeads(undefined, receipts, project, ['b'])).toEqual([]);
  });
});

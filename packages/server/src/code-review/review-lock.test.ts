import type { ProjectRecord } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import {
  automationVerdictCache,
  createServerReviewLock,
  headsWithoutReceipt,
  unreviewedHeads,
  withReviewHeads,
} from './review-lock.js';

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

describe('withReviewHeads', () => {
  const lock = {
    applies: () => true,
    exempt: vi.fn(),
    exempted: (_: string, h: string) => h === 'e',
  };
  const status = (headSha: string | undefined, over: Record<string, unknown> = {}) => ({
    phase: 'open',
    headSha,
    ...over,
  });

  it("marks open heads of the own repository by the merge route's check", async () => {
    const result = await withReviewHeads(
      lock,
      store(['c']),
      undefined,
      project,
      [
        status('c'),
        status('m'),
        status('e'), // exempted: the sandbox's review stands for it
        status('m', { phase: 'merged' }),
        status('m', { repository: { isDefault: false } }),
        status(undefined),
      ],
      automationVerdictCache(),
    );
    expect(result.map((row) => (row as { reviewHead?: string }).reviewHead)).toEqual([
      'cleared',
      'missing',
      'cleared',
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('adds nothing where the lock does not apply or the receipts cannot be read', async () => {
    const rows = [status('m')];
    expect(
      await withReviewHeads(
        undefined,
        store([]),
        undefined,
        project,
        rows,
        automationVerdictCache(),
      ),
    ).toEqual(rows);
    expect(
      await withReviewHeads(
        { ...lock, applies: () => false },
        store([]),
        undefined,
        project,
        rows,
        automationVerdictCache(),
      ),
    ).toEqual(rows);
    expect(
      await withReviewHeads(lock, store([]), undefined, undefined, rows, automationVerdictCache()),
    ).toEqual(rows);
    const broken = {
      codeReviews: { clearedHeads: vi.fn().mockRejectedValue(new Error('db down')) },
    };
    expect(
      await withReviewHeads(lock, broken, undefined, project, rows, automationVerdictCache()),
    ).toEqual(rows);
  });

  it('clears a head only dependency automation moved, asking the code host once', async () => {
    const automationOnlyHead = vi.fn(async (_p: unknown, branch: string) => {
      if (branch === 'unreadable') throw new Error('record unavailable');
      return branch === 'renovate/charts';
    });
    const verdicts = automationVerdictCache();
    const read = () =>
      withReviewHeads(
        lock,
        store(['c']),
        { automationOnlyHead },
        project,
        [
          status('m', { headRef: 'renovate/charts' }),
          status('m', { headRef: 'agent/1' }), // same commit, but an agent moved this branch
          status('m', { headRef: 'unreadable' }),
          status('m'), // no branch known, nothing to ask about
          status('c', { headRef: 'agent/2' }),
          status('m', { headRef: 'renovate/other', repository: { isDefault: false } }),
        ],
        verdicts,
      );
    const expected = ['cleared', 'missing', 'missing', 'missing', 'cleared', undefined];
    const heads = async () =>
      (await read()).map((row) => (row as { reviewHead?: string }).reviewHead);
    expect(await heads()).toEqual(expected);
    expect(await heads()).toEqual(expected);
    expect(automationOnlyHead.mock.calls.map((call) => call[1])).toEqual([
      'renovate/charts',
      'agent/1',
      'unreadable',
    ]);
  });

  it('does not let a slow code host hold up the status, and uses its answer later', async () => {
    vi.useFakeTimers();
    try {
      let answer!: (value: boolean) => void;
      const automationOnlyHead = vi.fn(
        () => new Promise<boolean>((resolve) => void (answer = resolve)),
      );
      const verdicts = automationVerdictCache();
      const onLateClear = vi.fn();
      const read = () =>
        withReviewHeads(
          lock,
          store([]),
          { automationOnlyHead },
          project,
          [status('m', { headRef: 'renovate/charts' })],
          verdicts,
          onLateClear,
        );
      // The overview and the branches route ask about the same head together.
      const first = Promise.all([read(), read()]);
      await vi.advanceTimersByTimeAsync(200);
      expect(await first).toMatchObject([[{ reviewHead: 'missing' }], [{ reviewHead: 'missing' }]]);
      expect(onLateClear).not.toHaveBeenCalled();
      answer(true);
      await vi.advanceTimersByTimeAsync(0);
      // Without the announcement the app would keep "Review missing" until the next poll.
      expect(onLateClear).toHaveBeenCalled();
      expect(await read()).toMatchObject([{ reviewHead: 'cleared' }]);
      expect(automationOnlyHead).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('headsWithoutReceipt', () => {
  const lock = { applies: () => true, exempt: vi.fn(), exempted: () => false };

  it('asks the code host once per automation head, and again later about a "no"', async () => {
    let clock = 0;
    const verdicts = automationVerdictCache(() => clock);
    const automationOnlyHead = vi.fn(async (_p: unknown, branch: string) => branch === 'bot-yes');
    const heads = [
      { branch: 'bot-yes', head: 'y', automation: true },
      { branch: 'bot-no', head: 'n', automation: true },
      { branch: 'agent', head: 'a', automation: false },
    ];
    const missing = await headsWithoutReceipt(
      lock,
      store([]),
      { automationOnlyHead },
      project,
      heads,
      verdicts,
    );
    expect([...missing!].sort()).toEqual(['a', 'n']);
    await headsWithoutReceipt(lock, store([]), { automationOnlyHead }, project, heads, verdicts);
    expect(automationOnlyHead).toHaveBeenCalledTimes(2);
    clock = 11 * 60_000;
    await headsWithoutReceipt(lock, store([]), { automationOnlyHead }, project, heads, verdicts);
    // A "yes" stays; a "no" may have been a failed read and is asked again.
    expect(automationOnlyHead.mock.calls.map((call) => call[1])).toEqual([
      'bot-yes',
      'bot-no',
      'bot-no',
    ]);
    expect(
      await headsWithoutReceipt(undefined, store([]), undefined, project, heads, verdicts),
    ).toBeUndefined();
    // Unreadable receipts: nothing is marked, the merge route still decides.
    const broken = {
      codeReviews: { clearedHeads: vi.fn().mockRejectedValue(new Error('db down')) },
    };
    expect(
      await headsWithoutReceipt(lock, broken, undefined, project, heads, verdicts),
    ).toBeUndefined();
  });
});

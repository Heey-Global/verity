import { describe, expect, it } from 'vitest';

import type { RateLimit } from '../ui/rateLimit.js';
import { overviewProviderLimitRows } from './sessionList.js';

const NOW_MS = 1_700_000_000_000;
const at = (hours: number) => Math.round(NOW_MS / 1000 + hours * 3600);
const reading = (usedPercent: number, extra: Partial<RateLimit> = {}): RateLimit => ({
  status: usedPercent >= 100 ? 'rejected' : 'allowed',
  window: 'five_hour',
  resetsAt: at(2),
  usedPercent,
  providerLabel: 'Claude',
  ...extra,
});
const max = { id: 'max', label: 'Max 20x', managed: true, isDefault: true };
const pro = { id: 'pro', label: 'Pro', managed: false, isDefault: false };

describe('provider limit rows per account', () => {
  // One row per account, the default first, so Home's rings show the account
  // new sessions run on and the details list the others.
  it('gives each account of a provider its own row, the default first', () => {
    const rows = overviewProviderLimitRows(
      [],
      [reading(4, { account: pro }), reading(38, { account: max })],
      NOW_MS,
    );
    expect(rows.map((row) => [row.account?.label, row.fiveHour?.usedPercent])).toEqual([
      ['Max 20x', 38],
      ['Pro', 4],
    ]);
    expect(rows[0]?.account).toEqual(max);
  });

  // A session's reading names no account, and the session may run on a spare
  // one: counted toward the default, a spare at its limit would read as the
  // default's limit and Home would warn about the wrong account.
  it('leaves a reading without an account out once several accounts are named', () => {
    const rows = overviewProviderLimitRows(
      [],
      [reading(4, { account: pro }), reading(38, { account: max }), reading(100)],
      NOW_MS,
    );
    expect(rows.map((row) => [row.account?.label, row.fiveHour?.usedPercent])).toEqual([
      ['Max 20x', 38],
      ['Pro', 4],
    ]);
  });

  it("counts a reading without an account toward the person's only account", () => {
    const rows = overviewProviderLimitRows(
      [],
      [reading(38, { account: max }), reading(100)],
      NOW_MS,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.fiveHour?.usedPercent).toBe(100);
  });

  it('names no account when the person has only one of a provider', () => {
    const rows = overviewProviderLimitRows([], [reading(38, { account: max })], NOW_MS);
    expect(rows).toEqual([
      {
        providerLabel: 'Claude',
        fiveHour: expect.objectContaining({ usedPercent: 38 }),
        weekly: null,
      },
    ]);
  });

  it("calls the administrator's instance sign-in by what it is", () => {
    const rows = overviewProviderLimitRows(
      [],
      [
        reading(10, { account: { label: null, managed: false, isDefault: true } }),
        reading(20, { account: pro }),
      ],
      NOW_MS,
    );
    expect(rows[0]?.account).toEqual({ label: 'Server sign-in', managed: false, isDefault: true });
    // An older server may send no label at all; it is still the instance sign-in.
    const unlabelled = { managed: false, isDefault: true } as unknown as typeof pro;
    const older = overviewProviderLimitRows(
      [],
      [reading(10, { account: unlabelled }), reading(20, { account: pro })],
      NOW_MS,
    );
    expect(older[0]?.account?.label).toBe('Server sign-in');
  });

  // Two unnamed accounts would both read "Claude" in the usage details, and the
  // person could not tell which one is near its limit.
  it('tells unnamed accounts of one provider apart by their id', () => {
    const unnamed = (id: string, isDefault: boolean) => ({
      id,
      label: null,
      managed: false,
      isDefault,
    });
    const rows = overviewProviderLimitRows(
      [],
      [
        reading(10, { account: unnamed('a1b2c3d4', true) }),
        reading(90, { account: unnamed('e5f6a7b8', false) }),
      ],
      NOW_MS,
    );
    expect(rows.map((row) => row.account?.label)).toEqual(['Claude (a1b2)', 'Claude (e5f6)']);
  });
});

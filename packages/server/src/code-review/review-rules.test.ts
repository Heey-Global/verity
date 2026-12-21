import { describe, expect, it } from 'vitest';
import { priorRound, reviewOutcome, ROUND_LIMIT } from './review-rules.js';

const clean = { ok: true as const, scan: 0, secretFindings: [], diffBytes: 10 };
const reviewed = (
  findings: Array<{ id?: string; severity: 'BLOCKER' | 'HIGH' | 'MEDIUM' | 'LOW' }>,
) => ({
  ok: true as const,
  model: 'opus',
  findings: findings.map((finding) => ({ ...finding, text: 'x' })),
});

describe('reviewOutcome', () => {
  it('passes without an open BLOCKER or HIGH, whatever else it found', () => {
    expect(
      reviewOutcome({ exported: clean, reviewed: reviewed([{ severity: 'MEDIUM' }]), round: 1 }),
    ).toMatchObject({ state: 'passed', model: 'opus' });
  });

  it('requests changes for a HIGH, and stops at the round limit', () => {
    const high = reviewed([{ id: 'F1', severity: 'HIGH' }]);
    expect(reviewOutcome({ exported: clean, reviewed: high, round: 1 }).state).toBe(
      'changes_requested',
    );
    expect(reviewOutcome({ exported: clean, reviewed: high, round: ROUND_LIMIT }).state).toBe(
      'round_limit',
    );
    // A person sent the last round back: this one may run past the limit once.
    const sentBack = {
      state: 'changes_requested' as const,
      overriddenBy: 'u',
      round: ROUND_LIMIT,
      findings: [],
      triage: [],
    };
    expect(
      reviewOutcome({ exported: clean, reviewed: high, round: ROUND_LIMIT + 1, previous: sentBack })
        .state,
    ).toBe('changes_requested');
    expect(
      reviewOutcome({
        exported: clean,
        reviewed: high,
        round: ROUND_LIMIT + 2,
        previous: { ...sentBack, overriddenBy: null },
      }).state,
    ).toBe('round_limit');
    // A dispute sent back below the limit grants no round beyond it.
    expect(
      reviewOutcome({
        exported: clean,
        reviewed: high,
        round: ROUND_LIMIT,
        previous: { ...sentBack, round: ROUND_LIMIT - 1 },
      }).state,
    ).toBe('round_limit');
  });

  it('turns a declined HIGH the reviewer raises again into a dispute', () => {
    const previous = {
      state: 'changes_requested' as const,
      overriddenBy: null,
      round: 1,
      findings: [{ id: 'F1', severity: 'HIGH' as const, text: 'retry loop' }],
      triage: [{ findingId: 'F1', verdict: 'declined' as const, reason: 'bounded by 3' }],
    };
    expect(
      reviewOutcome({
        exported: clean,
        reviewed: reviewed([{ id: 'F1', severity: 'HIGH' }]),
        round: 2,
        previous,
      }).state,
    ).toBe('disputed');
    // A different HIGH is a new finding, not the same dispute.
    expect(
      reviewOutcome({
        exported: clean,
        reviewed: reviewed([{ id: 'F2', severity: 'HIGH' }]),
        round: 2,
        previous,
      }).state,
    ).toBe('changes_requested');
  });

  it('ends at a secret-scan match or an allowlist change, before any review', () => {
    const found = {
      ...clean,
      scan: 1,
      secretFindings: [{ rule: 'github-pat', file: '.env', line: 1, commit: 'a'.repeat(40) }],
    };
    expect(reviewOutcome({ exported: found, round: 1 })).toMatchObject({
      state: 'secrets_found',
      secretFindings: found.secretFindings,
    });
    for (const scan of [4, 5])
      expect(reviewOutcome({ exported: { ...clean, scan }, round: 1 }).state).toBe('secrets_found');
  });

  it('fails, never passes, when the scan or the reviewer could not run', () => {
    for (const scan of [2, 128])
      expect(
        reviewOutcome({ exported: { ...clean, scan }, reviewed: reviewed([]), round: 1 }).state,
      ).toBe('failed');
    expect(reviewOutcome({ exported: clean, round: 1 }).state).toBe('failed');
    expect(reviewOutcome({ exported: { ok: false, error: 'no history' }, round: 1 })).toMatchObject(
      { state: 'failed', error: 'no history' },
    );
  });

  it('gives every finding an id of its own', () => {
    const outcome = reviewOutcome({
      exported: clean,
      reviewed: reviewed([
        { id: 'F1', severity: 'LOW' },
        { id: 'F1', severity: 'LOW' },
        { severity: 'LOW' },
      ]),
      round: 1,
    });
    const ids = outcome.findings.map((finding) => finding.id);
    expect(new Set(ids).size).toBe(3);
    // A generated id belongs to its round and never matches an earlier finding.
    expect(ids[2]).toBe('R1-3');
  });
});

describe('priorRound', () => {
  it('stays below the environment limit, blocking findings first', () => {
    const findings = Array.from({ length: 200 }, (_, i) => ({
      id: `F${String(i)}`,
      severity: i === 199 ? ('HIGH' as const) : ('LOW' as const),
      text: 'y'.repeat(4000),
    }));
    const encoded = priorRound({ findings, triage: [] })!;
    expect(encoded.length).toBeLessThanOrEqual(64 * 1024);
    const decoded = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as {
      findings: Array<{ id: string }>;
    };
    expect(decoded.findings[0]?.id).toBe('F199');
  });

  it('carries the agent triage next to each finding', () => {
    const encoded = priorRound({
      findings: [{ id: 'F1', severity: 'HIGH', text: 'x' }],
      triage: [{ findingId: 'F1', verdict: 'declined', reason: 'bounded' }],
    })!;
    expect(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))).toEqual({
      findings: [{ id: 'F1', severity: 'HIGH', text: 'x', triage: 'declined', reason: 'bounded' }],
    });
    expect(priorRound(undefined)).toBeUndefined();
  });
});

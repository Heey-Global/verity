import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { diagnosticsApprovalSummary } from './diagnosticsApprovalSummary.js';
import { permissionSummary } from './permissionSummary.js';

/** The top-level fields of the server's `diagnosticsRequestSchema`, read from its source. */
function serverFields(): string[] {
  const source = readFileSync(
    new URL('../../../server/src/control-diagnostics-tool.ts', import.meta.url),
    'utf8',
  );
  const body = /export const diagnosticsRequestSchema = z\s*\.object\(\{([\s\S]*?)\n {2}\}\)/u.exec(
    source,
  )?.[1];
  if (body === undefined) throw new Error('diagnosticsRequestSchema not found');
  return [...body.matchAll(/^ {4}([A-Za-z]+):/gmu)].map((match) => match[1] ?? '');
}

const sample: Record<string, unknown> = {
  sessionId: 's-1',
  projectId: 'p-1',
  runtime: { since: '2026-12-14T21:25:00Z', until: '2026-12-14T21:33:00Z' },
  matrixEvent: { accountId: 'a', sourceId: 'b', eventId: '$e1' },
};

describe('diagnosticsApprovalSummary', () => {
  // A field the server adds and this card does not word would be approved unseen,
  // because the summary marks the request as fully covered.
  it('words every field the server accepts', () => {
    const fields = serverFields();
    expect(fields.length).toBeGreaterThan(0);
    const review = { projectId: 'p-1', checkoutReviewOffset: 0 };
    expect(Object.keys({ ...sample, ...review }).sort()).toEqual([...fields].sort());
    expect(diagnosticsApprovalSummary(review)?.scope).toEqual([
      'Project: p-1',
      'Starting offset: 0',
    ]);
    expect(diagnosticsApprovalSummary(sample, { timeZone: 'Europe/Berlin' })).not.toBeNull();
  });

  it('keeps mixed or invalid review requests visible and distinguishes review from retirement', () => {
    const input = { projectId: 'p-1', checkoutReviewOffset: 5 };
    expect(permissionSummary('verity_diagnostics', input).lines.at(-1)?.text).toContain(
      'separate approval',
    );
    expect(diagnosticsApprovalSummary({ ...input, sessionId: 's' })).toBeNull();
    expect(diagnosticsApprovalSummary({ checkoutReviewOffset: 0 })).toBeNull();
    for (const offset of [-1, 0.5, 1024, '1'])
      expect(diagnosticsApprovalSummary({ ...input, checkoutReviewOffset: offset })).toBeNull();
  });
  it('shows the window in local time instead of UTC JSON', () => {
    const summary = diagnosticsApprovalSummary(
      { runtime: { since: '2026-12-14T21:25:00Z', until: '2026-12-14T21:33:00Z' } },
      { timeZone: 'Europe/Berlin' },
    );
    expect(summary?.period).toBe('14 Dec, 22:25–22:33');
    expect(summary?.scope).toEqual([]);
    expect(summary?.explanation).toMatch(/Nothing is changed/u);
  });

  it('names the default window and open-ended ones', () => {
    expect(diagnosticsApprovalSummary({})?.period).toBe('The last hour');
    expect(
      diagnosticsApprovalSummary(
        { runtime: { since: '2026-12-14T21:25:00Z' } },
        { timeZone: 'Europe/Berlin' },
      )?.period,
    ).toBe('From 14 Dec, 22:25 until now');
  });

  it('lists a selected session and project', () => {
    expect(diagnosticsApprovalSummary(sample)?.scope).toEqual([
      'Also the errors of session s-1',
      'Delivery status of Matrix message $e1 (account a, source b)',
      'Matrix import status of project p-1',
    ]);
  });

  it('falls back to the raw request for anything it does not know', () => {
    expect(diagnosticsApprovalSummary({ extra: true })).toBeNull();
    expect(diagnosticsApprovalSummary({ runtime: { since: 'yesterday' } })).toBeNull();
    expect(diagnosticsApprovalSummary({ runtime: { since: 'x', other: 1 } })).toBeNull();
    expect(diagnosticsApprovalSummary({ matrixEvent: { eventId: '$e' } })).toBeNull();
    expect(permissionSummary('verity_diagnostics', { extra: true }).title).toBe(
      'Allow Verity · Diagnostics?',
    );
  });

  it('titles the inbox and the session card in plain words', () => {
    const summary = permissionSummary('verity_diagnostics', {
      runtime: { since: '2026-12-14T21:25:00Z', until: '2026-12-14T21:33:00Z' },
    });
    expect(summary.title).toBe('Let the agent check the server status?');
    expect(summary.covered).toBe(true);
    expect(summary.lines.at(-1)?.text).toMatch(/secrets/u);
  });
});

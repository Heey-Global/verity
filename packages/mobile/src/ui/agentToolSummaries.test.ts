import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { exitPlanModeSummary, publishProgressSummary } from './agentToolSummaries.js';
import { permissionOverview } from './permissionOverview.js';
import { permissionSummary } from './permissionSummary.js';

/** The fields of the server's `publishSessionProgressRequestSchema`, read from its source. */
function publishFields(): string[] {
  const source = readFileSync(
    new URL('../../../events/src/session-observation-tool.ts', import.meta.url),
    'utf8',
  );
  const body =
    /export const publishSessionProgressRequestSchema = z\s*\.object\(\{([\s\S]*?)\n {2}\}\)/u.exec(
      source,
    )?.[1];
  if (body === undefined) throw new Error('publishSessionProgressRequestSchema not found');
  return [...body.matchAll(/^ {4}(\w+):/gmu)].map((match) => match[1] ?? '');
}

const update = {
  summary: 'Fixed the backup snapshot path.\nAll focused tests passed.',
  outcomeDelivered: true,
  blocker: 'CI has to run the full build.',
  requiredDecision: 'Deploy to staging now?',
};

describe('publishProgressSummary', () => {
  // The card claims to show the whole update; a field the server adds would be approved unseen.
  it('words every field the server accepts', () => {
    expect(Object.keys(update).sort()).toEqual(publishFields().sort());
    expect(publishProgressSummary(update)).not.toBeNull();
  });

  it('says what sharing does with the task', () => {
    const summary = publishProgressSummary(update);
    expect(summary?.title).toBe('Share this progress update with Verity?');
    expect(summary?.summary).toBe(update.summary);
    expect(summary?.outcome).toBe('Marks the task as done');
    expect(publishProgressSummary({ ...update, outcomeDelivered: false })?.outcome).toBe(
      'The task is still in progress',
    );
  });

  it('leaves a shape it does not know to the readable fields', () => {
    expect(publishProgressSummary({ ...update, extra: 1 })).toBeNull();
    expect(publishProgressSummary({ summary: 'x' })).toBeNull();
  });

  it('gives the session card and Home the same words', () => {
    const summary = permissionSummary('verity_publish_session_progress', update);
    expect(summary.covered).toBe(true);
    expect(summary.lines.map((line) => line.text)).toEqual([
      update.summary,
      `Blocker: ${update.blocker}`,
      `Needs a decision: ${update.requiredDecision}`,
      'Marks the task as done',
    ]);
  });
});

describe('exitPlanModeSummary', () => {
  it('names the request instead of the tool', () => {
    expect(exitPlanModeSummary({ plan: '# Plan\n1. Step' })).toEqual({
      title: 'Approve this plan and start implementing?',
      plan: '# Plan\n1. Step',
    });
    expect(permissionSummary('ExitPlanMode', { plan: '# Ship it\nmore' })).toMatchObject({
      title: 'Approve this plan and start implementing?',
      lines: [{ text: '# Ship it' }],
    });
    expect(exitPlanModeSummary({ plan: 'x', other: 1 })).toBeNull();
    // Unread input still ends plan mode: the title says so, and the fields stay in view.
    expect(permissionSummary('ExitPlanMode', { plan: 'x', other: 1 })).toEqual({
      title: 'Approve this plan and start implementing?',
      lines: [],
      covered: false,
    });
  });
});

describe('overview of an unknown tool', () => {
  // Home and notifications show this line; JSON there is what the approval card no longer shows.
  it('never shows the request as JSON', () => {
    const overview = permissionOverview('verity_unknown', {
      nested: { deep: true },
      list: [1, 2],
      summary: 'Create the December invoice',
    });
    expect(JSON.stringify([overview.title, overview.message, overview.lines])).not.toMatch(
      /\\"|\{\\|\[\d/u,
    );
    expect(overview.message).toBe('Create the December invoice');
  });
});

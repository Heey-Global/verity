import { describe, expect, it } from 'vitest';

import { projectQAStateSchema, qaRepairBlockerKinds, type QAIssue } from '../project-qa-api.js';
import {
  QA_CASE_PHASES,
  QA_HISTORY_DAYS,
  qaDay,
  qaDuration,
  qaHistory,
  qaHistoryView,
  qaBlockerLabel,
  qaInProgress,
  qaInProgressView,
  qaCasePhase,
  qaNextStep,
} from './qaCases.js';

const NOW = Date.parse('2026-11-21T12:00:00');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const issue = (over: Partial<QAIssue> = {}): QAIssue => ({
  id: 'i1',
  key: 'pr:3147',
  title: 'Update glob to 14.0.6',
  author: null,
  state: 'open',
  reason: null,
  detail: null,
  revision: 'abc',
  failing: 'Lint',
  checks: ['Lint'],
  url: 'https://github.com/acme/app/pull/3147',
  incidents: 1,
  roundsUsed: 0,
  roundsAllowed: 2,
  repairing: false,
  sessionId: null,
  sessionName: null,
  originSessionId: null,
  detectedAt: ago(40),
  updatedAt: ago(10),
  stage: null,
  repairNow: false,
  ...over,
});
const STATE = {
  enabled: true,
  coding: true,
  mode: 'automatic',
  sessionId: null,
  brakeAt: null,
  checkedAt: null,
  sources: {
    pullRequests: { readable: true, failing: 1 },
    ci: { readable: true, failing: 0 },
  },
  repairSessions: [],
};
const phase = (over: Partial<QAIssue>) => QA_CASE_PHASES[qaInProgressView(issue(over)).phase];

describe('cases in progress, as the server stages them', () => {
  const staged = (stage: QAIssue['stage'], over: Partial<QAIssue> = {}) =>
    qaInProgressView(issue({ stage, ...over }));

  it('shows a case red again after a try as failed, with the reason it waits', () => {
    // Tries alone once made this "Checking" while the forge showed it red.
    const view = staged(
      { phase: 'failed', blocker: { kind: 'next_review', at: '2026-11-21T05:37:00' } },
      { roundsUsed: 2, roundsAllowed: 5, failing: '2 of 9 checks failed' },
    );
    expect(QA_CASE_PHASES[view.phase]).toBe('Failed');
    expect(view.subtitle).toBe(
      'PR #3147 · 2 of 9 checks failed · failed after try 2 of 5 · QA looks at it at 05:37',
    );
  });

  it('says why nobody repairs a failed case', () => {
    expect(staged({ phase: 'failed', blocker: { kind: 'fork' } }).subtitle).toBe(
      'PR #3147 · Lint · fork PR, QA can’t push here',
    );
    expect(staged({ phase: 'failed', blocker: { kind: 'queued', ahead: 2 } }).subtitle).toBe(
      'PR #3147 · Lint · queued, 2 ahead',
    );
    expect(staged({ phase: 'failed', blocker: { kind: 'own_session' } }).subtitle).toBe(
      'PR #3147 · Lint · waiting for its session',
    );
  });

  it('names who repairs and when checks run', () => {
    const repairing = staged({ phase: 'repairing', blocker: null }, { originSessionId: 's' });
    expect(QA_CASE_PHASES[repairing.phase]).toBe('Repairing');
    expect(repairing.subtitle).toBe('PR #3147 · Lint · its session repairs, try 1 of 2');
    const checking = staged({ phase: 'checking', blocker: null }, { roundsUsed: 1 });
    expect(QA_CASE_PHASES[checking.phase]).toBe('Checking');
    expect(checking.subtitle).toBe('PR #3147 · Lint · checks running after try 1 of 2');
  });

  it('labels every reason the server sends', () => {
    for (const kind of qaRepairBlockerKinds)
      expect(qaBlockerLabel({ kind, ahead: 0, at: ago(0) })).toMatch(/\S/);
  });

  it('keeps the page when a newer server sends a reason this app does not know', () => {
    const parsed = projectQAStateSchema.parse({
      ...STATE,
      issues: [{ ...issue(), stage: { phase: 'failed', blocker: { kind: 'later' } } }],
    });
    expect(parsed.issues[0]?.stage).toEqual({ phase: 'failed', blocker: null });
  });
});

describe('the case page', () => {
  it('says what comes next and when, for a case nobody repairs yet', () => {
    expect(
      qaNextStep(
        issue({
          stage: { phase: 'failed', blocker: { kind: 'next_review', at: '2026-11-21T05:37:00' } },
        }),
      ),
    ).toBe('QA starts a repair at 05:37.');
    expect(qaNextStep(issue({ stage: { phase: 'failed', blocker: { kind: 'fork' } } }))).toBe(
      'Nothing. The pull request comes from a fork QA can’t push to.',
    );
    expect(
      qaNextStep(
        issue({ stage: { phase: 'checking', blocker: null }, roundsUsed: 2, roundsAllowed: 5 }),
      ),
    ).toBe('The checks decide whether try 2 of 5 worked.');
  });

  it('has a next step for every reason the server sends', () => {
    // A reason without its sentence would leave "Next:" empty on the case page.
    for (const kind of qaRepairBlockerKinds)
      expect(
        qaNextStep(issue({ stage: { phase: 'failed', blocker: { kind, ahead: 1, at: ago(0) } } })),
      ).toMatch(/\S/);
  });

  it('waits for the user on a stopped case and says nothing once it is fixed', () => {
    expect(qaNextStep(issue({ state: 'needs_you' }))).toBe(
      'Your answer. QA does nothing until then.',
    );
    expect(qaNextStep(issue({ state: 'resolved' }))).toBeNull();
    // An older server sends no stage; the page then claims nothing.
    expect(qaNextStep(issue())).toBeNull();
  });

  it('puts every case on the same phase bar as the list', () => {
    const red = issue({ stage: { phase: 'failed', blocker: null }, roundsUsed: 1 });
    expect(qaCasePhase(red)).toBe(qaInProgressView(red).phase);
    expect(QA_CASE_PHASES[qaCasePhase(issue({ state: 'needs_you' }))]).toBe('Failed');
    expect(QA_CASE_PHASES[qaCasePhase(issue({ state: 'resolved' }))]).toBe('Green');
    expect(qaCasePhase(issue({ state: 'taken_over' }))).toBe(-1);
  });

  it('reads failed checks and the link from newer servers and tolerates older ones', () => {
    const older: Partial<QAIssue> = issue();
    delete older.checks;
    delete older.url;
    const parsed = projectQAStateSchema.parse({ ...STATE, issues: [older] });
    expect(parsed.issues[0]).toMatchObject({ checks: [], url: null });
    const bad = projectQAStateSchema.parse({
      ...STATE,
      issues: [{ ...issue(), checks: 'Lint', url: 'javascript:alert(1)' }],
    });
    expect(bad.issues[0]).toMatchObject({ checks: [], url: null });
  });
});

describe('cases in progress from older servers', () => {
  it('names the phase from who works on the case and whether a try has ended', () => {
    expect(phase({})).toBe('Failed');
    expect(phase({ repairing: true, roundsUsed: 1 })).toBe('Repairing');
    // The session that owns the pull request repairs it before QA ever tries.
    expect(phase({ originSessionId: 's' })).toBe('Repairing');
    expect(phase({ roundsUsed: 1 })).toBe('Checking');
  });

  it('says who repairs and which try it is', () => {
    expect(qaInProgressView(issue({ repairing: true, roundsUsed: 1 })).subtitle).toBe(
      'PR #3147 · Lint · QA repairs, try 1 of 2',
    );
    expect(
      qaInProgressView(issue({ repairing: true, roundsUsed: 0, originSessionId: 's' })).subtitle,
    ).toBe('PR #3147 · Lint · its session repairs, try 1 of 2');
    expect(qaInProgressView(issue({ title: null, failing: null })).subtitle).toBe(
      'waiting for a repair',
    );
    expect(qaInProgressView(issue({ title: null })).title).toBe('PR #3147');
  });

  it('lists only open cases, newest failure first', () => {
    const cases = qaInProgress([
      issue({ id: 'old', detectedAt: ago(90) }),
      issue({ id: 'stopped', state: 'needs_you' }),
      issue({ id: 'done', state: 'resolved' }),
      issue({ id: 'new', detectedAt: ago(5) }),
    ]);
    expect(cases.map((row) => row.id)).toEqual(['new', 'old']);
  });
});

describe('case history', () => {
  it('tells how a fixed case ended and how long it took', () => {
    expect(
      qaHistoryView(
        issue({ state: 'resolved', roundsUsed: 1, detectedAt: ago(39), updatedAt: ago(10) }),
        NOW,
      ),
    ).toMatchObject({ intent: 'ready', subtitle: 'Today · fixed in 29 min · QA repair, 1 try' });
    // A check that failed on several pushes is still one case.
    expect(
      qaHistoryView(issue({ state: 'resolved', incidents: 4, originSessionId: 's' }), NOW).subtitle,
    ).toBe('Today · failed on 4 revisions · fixed in 30 min · by its session');
    expect(
      qaHistoryView(issue({ state: 'taken_over', roundsUsed: 2, updatedAt: ago(26 * 60) }), NOW),
    ).toMatchObject({
      intent: 'needsSetup',
      subtitle: 'Yesterday · stopped after 2 tries · you took over',
    });
    expect(qaHistoryView(issue({ state: 'deferred' }), NOW).intent).toBe('unknown');
    expect(qaHistoryView(issue({ state: 'deferred', key: 'workflow:ci' }), NOW).subtitle).toBe(
      'Today · put off until the next revision',
    );
  });

  it('keeps settled cases of the history window only, newest first, and counts the fixed', () => {
    const window = QA_HISTORY_DAYS * 24 * 60;
    const { cases, quiet, summary } = qaHistory(
      [
        issue({ id: 'older', state: 'resolved', roundsUsed: 1, updatedAt: ago(60) }),
        issue({ id: 'open' }),
        issue({ id: 'expired', state: 'resolved', roundsUsed: 1, updatedAt: ago(window + 1) }),
        issue({ id: 'took', state: 'taken_over', updatedAt: ago(5) }),
        issue({ id: 'newer', state: 'resolved', originSessionId: 's', updatedAt: ago(20) }),
        issue({ id: 'self', state: 'resolved', updatedAt: ago(30) }),
        issue({ id: 'self2', state: 'resolved', updatedAt: ago(3) }),
      ],
      NOW,
    );
    // QA, the owning session and the user each worked on a case; those keep a row.
    expect(cases.map((row) => row.id)).toEqual(['took', 'newer', 'older']);
    // Green again by itself: one row for all of them, not one row each.
    expect(quiet.map((row) => row.id)).toEqual(['self2', 'self']);
    expect(summary).toBe('5 cases · 2 repaired · 2 fixed on their own');
  });

  it('leaves out what is zero from the count line', () => {
    const one = qaHistory([issue({ state: 'resolved', updatedAt: ago(5) })], NOW);
    expect(one.summary).toBe('1 case · 1 fixed on its own');
    expect(qaHistory([], NOW).summary).toBe('0 cases');
  });
});

describe('durations and days', () => {
  it('reads like a person would say it', () => {
    expect(qaDuration(20_000)).toBe('under a minute');
    expect(qaDuration(29 * 60_000)).toBe('29 min');
    expect(qaDuration(125 * 60_000)).toBe('2h 5m');
    expect(qaDuration(120 * 60_000)).toBe('2h');
    expect(qaDuration(3 * 24 * 3_600_000)).toBe('3 days');
    expect(qaDay(ago(60), NOW)).toBe('Today');
    expect(qaDay(ago(20 * 24 * 60), NOW)).toBe('Nov 1');
  });
});

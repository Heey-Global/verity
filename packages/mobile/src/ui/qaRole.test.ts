import { describe, expect, it } from 'vitest';

import type { ProjectRecord } from '../api.js';
import type { ProjectQASummary } from '../project-qa-api.js';
import { parseQAPush } from '../push/payload.js';
import { inboxItems, inboxSummary } from './inbox.js';
import { qaActivityView, qaIssueLabel, qaIssueTitle, qaRowView, qaWhen } from './qaRole.js';

const NOW = Date.parse('2026-11-21T08:20:00Z');
const summary = (over: Partial<ProjectQASummary> = {}): ProjectQASummary => ({
  mode: 'automatic',
  health: 'healthy',
  checkedAt: new Date(NOW - 60_000).toISOString(),
  open: 0,
  repairing: 0,
  needsYou: 0,
  failingPullRequests: 0,
  failingWorkflows: 0,
  withSessions: 0,
  qaRepair: null,
  stopped: [],
  ...over,
});
const project = (over: Partial<ProjectRecord> = {}): ProjectRecord => ({
  id: 'p1',
  owner: 'acme',
  repo: 'website',
  containerName: 'c',
  kind: 'github',
  imageRef: null,
  state: 'active',
  provisionError: null,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-11-03T09:00:00Z',
  ...over,
});

describe('qaRowView', () => {
  it('is green only after a fresh, complete check', () => {
    const clear = qaRowView(summary(), NOW);
    expect(clear.state).toBe('clear');
    expect(clear.sources).toEqual([
      { label: 'PRs ok', intent: 'ready' },
      { label: 'CI ok', intent: 'ready' },
    ]);
    expect(clear.checked).toMatch(/^Checked \d\d:\d\d$/);
    // An old check vouches for nothing.
    const stale = qaRowView(summary({ checkedAt: new Date(NOW - 30 * 60_000).toISOString() }), NOW);
    expect(stale.state).toBe('access');
    expect(stale.checked).toBeNull();
    expect(stale.sources.every((s) => s.intent === 'unknown')).toBe(true);
    expect(qaRowView(summary({ checkedAt: null }), NOW).subtitle).toBe('Not checked yet');
  });

  it('shows an unreadable source instead of green', () => {
    const view = qaRowView(summary({ health: 'workflow-monitoring-unsupported' }), NOW);
    expect(view.state).toBe('access');
    expect(view.subtitle).toBe("Can't read Actions");
    expect(view.sources).toEqual([
      { label: 'PRs ok', intent: 'ready' },
      { label: 'CI unreadable', intent: 'unknown' },
    ]);
    expect(qaRowView(summary({ health: 'unavailable' }), NOW).subtitle).toBe(
      "Can't read pull requests",
    );
  });

  it('puts a decision first and names the pull request it is about', () => {
    const stopped = {
      id: 'i',
      key: 'pr:85',
      title: 'Bump x-wing to 0.4',
      reason: 'rounds-exhausted' as const,
      detail: null,
      updatedAt: '2026-11-21T08:09:00Z',
    };
    const view = qaRowView(
      summary({ needsYou: 1, open: 3, failingPullRequests: 2, stopped: [stopped] }),
      NOW,
    );
    expect(view.state).toBe('needsYou');
    expect(view.subtitle).toBe('PR #85 “Bump x-wing to 0.4”');
    expect(view.sources[0]).toEqual({ label: 'PRs 2', intent: 'needsSetup' });
    expect(
      qaRowView(summary({ needsYou: 2, stopped: [stopped, { ...stopped, id: 'j' }] }), NOW)
        .subtitle,
    ).toBe('2 decisions');
  });

  it('says whether sessions or QA itself repair what fails', () => {
    expect(
      qaRowView(summary({ open: 3, failingPullRequests: 3, withSessions: 3 }), NOW),
    ).toMatchObject({ state: 'watching', subtitle: '3 PRs with their sessions' });
    expect(
      qaRowView(
        summary({
          open: 2,
          repairing: 1,
          failingPullRequests: 1,
          failingWorkflows: 1,
          withSessions: 1,
          qaRepair: { key: 'workflow:ci', title: 'CI', tries: 1, allowed: 2 },
        }),
        NOW,
      ).subtitle,
    ).toBe('Repairing Workflow ci · try 1 of 2 · 1 PR with their sessions');
    expect(qaRowView(summary({ open: 1, failingWorkflows: 1 }), NOW).subtitle).toBe('1 failing');
    // Nothing failing and nothing open: all clear, with the time of the check.
    expect(qaRowView(summary(), NOW).subtitle).toMatch(/^Checked \d\d:\d\d$/);
  });

  it('makes no claim while paused or switched off', () => {
    expect(qaRowView(summary({ mode: 'paused', needsYou: 2 }), NOW)).toMatchObject({
      state: 'paused',
      sources: [],
      checked: null,
    });
    expect(qaRowView(summary({ mode: 'off' }), NOW)).toMatchObject({ state: 'off', sources: [] });
  });
});

describe('QA on Home', () => {
  it('raises one answerable item per stopped issue, sent by the project QA', () => {
    const items = inboxItems({
      sessions: [],
      now: NOW,
      projects: [
        project({
          qaSummary: summary({
            needsYou: 1,
            stopped: [
              {
                id: 'issue-88',
                key: 'pr:88',
                title: 'Pin Node 24',
                reason: 'rounds-exhausted',
                detail: null,
                updatedAt: '2026-11-21T08:09:00Z',
              },
            ],
          }),
        }),
      ],
    });
    const qa = items.filter((item) => item.kind === 'qa_stop');
    expect(qa).toHaveLength(1);
    expect(qa[0]).toMatchObject({
      title: 'PR #88 “Pin Node 24” needs you',
      context: 'QA · acme/website',
      tag: 'Needs you',
      projectId: 'p1',
    });
    expect(qa[0]!.dismiss).toBeUndefined();
    expect(qa[0]!.actions.map((a) => a.label)).toEqual(['Try again', 'Take over', 'Later']);
    expect(qa[0]!.actions[0]).toMatchObject({
      kind: 'qa_decision',
      projectId: 'p1',
      issueId: 'issue-88',
      decision: 'another_round',
    });
    expect(inboxSummary(qa)).toBe('1 QA decision');
  });

  it('raises nothing for archived, paused or unwatched projects', () => {
    const stopped = summary({
      stopped: [
        { id: 'i', key: 'workflow:ci', title: null, reason: null, detail: null, updatedAt: '' },
      ],
    });
    expect(
      inboxItems({
        sessions: [],
        now: NOW,
        projects: [
          project({ archived: true, qaSummary: stopped }),
          project({ id: 'p2' }),
          project({ id: 'p3', qaSummary: { ...stopped, mode: 'paused' } }),
        ],
      }).filter((item) => item.kind === 'qa_stop'),
    ).toEqual([]);
  });
});

it('labels issues by their resource and the title people recognize', () => {
  expect(qaIssueLabel('pr:88')).toBe('PR #88');
  expect(qaIssueLabel('workflow:nightly')).toBe('Workflow nightly');
  expect(qaIssueTitle('pr:88', 'Pin Node 24')).toBe('PR #88 “Pin Node 24”');
  expect(qaIssueTitle('pr:88', null)).toBe('PR #88');
  // A workflow's name is not repeated.
  expect(qaIssueTitle('workflow:nightly', 'nightly')).toBe('Workflow nightly');
});

describe('QA activity', () => {
  const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
  const entry = (over: Partial<Parameters<typeof qaActivityView>[0]>) => ({
    id: '1',
    at: at(5),
    kind: 'failed' as const,
    key: 'pr:3062',
    title: 'Login flow',
    issueId: 'i',
    sessionId: null,
    sessionName: null,
    owned: false,
    detail: null,
    ...over,
  });

  it('says who fixes a failure', () => {
    expect(qaActivityView(entry({ sessionId: 's', sessionName: 'Login' }), NOW)).toMatchObject({
      title: 'PR #3062 “Login flow” failed',
      subtitle: `${qaWhen(at(5), NOW)} · “Login” is fixing it, QA watches`,
      intent: 'unknown',
    });
    expect(qaActivityView(entry({}), NOW).subtitle).toContain('no session owns it');
    // Its session was deleted since: still its session's work, not QA's.
    expect(qaActivityView(entry({ owned: true }), NOW).subtitle).toContain(
      'its session is fixing it',
    );
  });

  it('counts tries, fixes, stops and answers in plain words', () => {
    expect(
      qaActivityView(
        entry({ kind: 'repair_started', detail: '1/2', sessionName: 'QA · CI repair' }),
        NOW,
      ).subtitle,
    ).toContain('try 1 of 2 in “QA · CI repair”');
    expect(qaActivityView(entry({ kind: 'fixed' }), NOW)).toMatchObject({
      title: 'PR #3062 “Login flow” is green again',
      intent: 'ready',
    });
    expect(
      qaActivityView(entry({ kind: 'needs_you', detail: 'rounds-exhausted' }), NOW).subtitle,
    ).toContain('QA tried and it still fails.');
    expect(qaActivityView(entry({ kind: 'decided', detail: 'defer' }), NOW).title).toBe(
      'You put it off until it changes',
    );
  });

  it('dates steps relative to today', () => {
    expect(qaWhen(at(5), NOW)).toMatch(/^\d\d:\d\d$/);
    expect(qaWhen(at(60 * 24), NOW)).toMatch(/^Yesterday \d\d:\d\d$/);
  });
});

it('accepts only a complete QA push and never treats it as an action', () => {
  expect(parseQAPush({ kind: 'qa', projectId: 'p1', issueId: 'i', deviceId: 'd' })).toEqual({
    kind: 'qa',
    projectId: 'p1',
    issueId: 'i',
    deviceId: 'd',
  });
  expect(parseQAPush({ kind: 'qa', projectId: 'p1' })).toBeNull();
  expect(parseQAPush({ kind: 'vulnerability', projectId: 'p1', deviceId: 'd' })).toBeNull();
});

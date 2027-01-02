import { describe, expect, it } from 'vitest';

import type { ProjectRecord, SessionSummary, UpcomingMeeting } from '../api.js';
import { inboxItems, inboxSummary, inboxView, MEETING_LEAD_MS, type InboxItem } from './inbox.js';
import { sessionWorkSections } from './sessionWork.js';
import { permissionSummary } from './permissionSummary.js';

const ZERO_USAGE = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  turns: 0,
};
const NOW = Date.parse('2026-11-03T09:46:00Z');

function session(id: string, over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: id,
    worktree: `/wt/${id}`,
    model: 'm',
    name: id,
    projectId: 'p1',
    status: 'completed',
    usage: ZERO_USAGE,
    lastActivityAt: NOW - 60_000,
    ...over,
  };
}

function project(over: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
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
  };
}

function meeting(over: Partial<UpcomingMeeting> = {}): UpcomingMeeting {
  return {
    eventKey: 'cal:weekly',
    title: 'Weekly sync',
    startsAt: NOW + 14 * 60_000,
    endsAt: NOW + 74 * 60_000,
    calendar: 'Work',
    provider: 'meet',
    decision: null,
    meetingId: null,
    ...over,
  };
}

const readyPr = {
  number: 2031,
  title: 'Update uuid to v14',
  url: 'https://github.com/acme/website/pull/2031',
  phase: 'open' as const,
  pipeline: 'success' as const,
  mergeable: true,
  viewerCanMerge: true,
  checks: { completed: 3, total: 3, successful: 3, failed: 0, pending: 0 },
};

const kinds = (items: readonly InboxItem[]) => items.map((item) => item.kind);
const labels = (item: InboxItem | undefined) => item?.actions.map((action) => action.label);

describe('inboxItems', () => {
  it('is empty when nothing needs the operator', () => {
    const items = inboxItems({ sessions: [session('quiet')], projects: [project()], now: NOW });
    expect(items).toEqual([]);
    expect(inboxSummary(items)).toBe('Nothing needs you right now.');
  });

  it('offers a session’s choices as answers, plus its own answer', () => {
    const [item] = inboxItems({
      sessions: [
        session('form', {
          openChoices: {
            question: 'Which library?',
            options: [{ label: 'Zod' }, { label: 'Valibot' }],
          },
        }),
      ],
      projects: [project()],
      now: NOW,
    });
    expect(item).toMatchObject({
      kind: 'question',
      title: 'Which library?',
      context: 'acme/website · form',
    });
    expect(item?.actions).toEqual([
      { kind: 'answer', label: 'Zod', sessionId: 'form', answer: 'Zod' },
      { kind: 'answer', label: 'Valibot', sessionId: 'form', answer: 'Valibot' },
      { kind: 'open_session', label: 'Own answer', sessionId: 'form' },
    ]);
  });

  it('sends a multi-select question to the session instead of answering one option', () => {
    const [item] = inboxItems({
      sessions: [
        session('pick', {
          openChoices: { options: [{ label: 'A' }, { label: 'B' }], multiSelect: true },
        }),
      ],
      projects: [project()],
      now: NOW,
    });
    expect(labels(item)).toEqual(['Answer']);
  });

  it('keys a question by what it asks and a crash by the turn it ended', () => {
    const keyOf = (over: Parameters<typeof session>[1]) =>
      inboxItems({ sessions: [session('s', over)], projects: [project()], now: NOW })[0]?.key;
    const asked = {
      status: 'completed' as const,
      openChoices: {
        question: 'Which library?',
        options: [{ label: 'Zod' }, { label: 'Valibot' }],
      },
    };
    // Unrelated activity must not bring an answered question back…
    expect(keyOf({ ...asked, eventCount: 10, lastActivityAt: 1 })).toBe(
      keyOf({ ...asked, eventCount: 11, lastActivityAt: 2 }),
    );
    // …and a new question in a quick next turn must not inherit the answered one.
    expect(keyOf(asked)).not.toBe(
      keyOf({ ...asked, openChoices: { question: 'Which port?', options: [{ label: '3000' }] } }),
    );
    // A crash after Resume is a new item, not the one already resumed.
    expect(keyOf({ status: 'crashed', eventCount: 10 })).not.toBe(
      keyOf({ status: 'crashed', eventCount: 14 }),
    );
  });

  it('shows a prose question, and a later one although the first was dismissed', () => {
    const view = (openQuestionSeq: number | undefined, inboxDismissed: string[]) =>
      inboxView({
        sessions: [
          session('ask', {
            status: 'awaiting_input',
            inboxDismissed,
            ...(openQuestionSeq === undefined ? {} : { openQuestionSeq }),
          }),
        ],
        projects: [project()],
        now: NOW,
      });
    const first = view(4, []).visible[0];
    expect(first).toMatchObject({ kind: 'question', title: 'Waiting for your answer' });
    expect(view(4, [first!.key]).visible).toEqual([]);
    expect(view(9, [first!.key]).visible).toHaveLength(1);
    // An older server does not number its questions.
    expect(view(undefined, []).visible).toHaveLength(1);
  });

  it('decides described permissions in place and opens the rest', () => {
    const items = inboxItems({
      sessions: [
        session('egress', {
          status: 'awaiting_input',
          permissionAwaitingInput: true,
          pendingPermissions: ['t1', 't2', 'link-1'],
          pendingPermissionRequests: [
            {
              toolUseId: 't1',
              tool: 'WebFetch',
              riskClass: 'ask',
              input: { url: 'https://api.exa.ai' },
            },
            // Too large for the summary: no input means no blind Allow.
            { toolUseId: 't2', tool: 'Write', riskClass: 'ask' },
          ],
        }),
      ],
      projects: [project()],
      now: NOW,
    });
    const permissions = items.filter((item) => item.kind === 'permission');
    expect(permissions.map(labels)).toEqual([
      ['Allow once', 'Deny', 'Open'],
      ['Review'],
      ['Review'],
    ]);
    expect(permissions[0]?.actions[0]).toMatchObject({ kind: 'allow', toolUseId: 't1' });
    // A short covered address is complete without a second JSON copy.
    expect(permissions[0]?.lines).toEqual([{ kind: 'code', text: 'https://api.exa.ai' }]);
    for (const item of permissions) expect(item).not.toHaveProperty('request');
    // An awaiting session whose question IS the permission is not also a question.
    expect(kinds(items)).not.toContain('question');
  });

  it.each([{ activeOnly: false }, { project: 'pulse', activeOnly: false }])(
    'shows session listings like the session card, without raw JSON: %j',
    (input) => {
      const items = inboxItems({
        sessions: [
          session('listing', {
            status: 'awaiting_input',
            permissionAwaitingInput: true,
            pendingPermissions: ['list'],
            pendingPermissionRequests: [
              {
                toolUseId: 'list',
                tool: 'verity_list_sessions',
                riskClass: 'ask',
                input,
              },
            ],
          }),
        ],
        projects: [project()],
        now: NOW,
      });
      const item = items.find((entry) => entry.kind === 'permission');
      expect(item?.lines).toBeUndefined();
      expect(item?.message).toContain('metadata only');
      expect(item).not.toHaveProperty('request');
      expect(item).not.toHaveProperty('requestOpen');
      expect(labels(item)).toEqual(['Review']);
    },
  );

  it('keeps secret-run approvals compact and routes review to the session', () => {
    const input = {
      command: ['/usr/local/bin/cluster-inspect', 'job', 'e2e'],
      secrets: [
        { env: 'TS_AUTHKEY_FILE', injection: 'file', secretAlias: 'TAILSCALE_AUTH_KEY' },
        { env: 'KUBECONFIG_B64_FILE', injection: 'file', secretAlias: 'KUBECONFIG' },
      ],
    };
    const [item] = inboxItems({
      sessions: [
        session('k8s', {
          status: 'awaiting_input',
          permissionAwaitingInput: true,
          pendingPermissions: ['t1'],
          pendingPermissionRequests: [
            { toolUseId: 't1', tool: 'verity_secret_run', riskClass: 'ask', input },
          ],
        }),
      ],
      projects: [project()],
      now: NOW,
    });
    // Home showed the tool's name and a JSON dump; the session asked a question.
    expect(item?.title).toBe(permissionSummary('verity_secret_run', input).title);
    expect(item?.title).toBe('Run trusted command with 2 secrets?');
    expect(item?.lines).toBeUndefined();
    expect(item?.message).toBeUndefined();
    expect(item).not.toHaveProperty('request');
    expect(item?.actions).toEqual([{ kind: 'open_session', label: 'Review', sessionId: 'k8s' }]);
  });

  it('shows a known address once without raw input', () => {
    const [item] = inboxItems({
      sessions: [
        session('egress', {
          status: 'awaiting_input',
          permissionAwaitingInput: true,
          pendingPermissions: ['t1'],
          pendingPermissionRequests: [
            {
              toolUseId: 't1',
              tool: 'WebFetch',
              riskClass: 'ask',
              input: { url: 'https://api.exa.ai' },
            },
          ],
        }),
      ],
      projects: [project()],
      now: NOW,
    });
    // Home opened on the JSON; the address is what the operator decides on.
    expect(item?.lines).toEqual([{ kind: 'code', text: 'https://api.exa.ai' }]);
    expect(item?.message).toBeUndefined();
    expect(item).not.toHaveProperty('request');
  });

  it('keeps an unknown summary as a single preview and reviews the exact session', () => {
    const [item] = inboxItems({
      sessions: [
        session('firewall', {
          status: 'awaiting_input',
          permissionAwaitingInput: true,
          pendingPermissions: ['repair'],
          pendingPermissionRequests: [
            {
              toolUseId: 'repair',
              tool: 'unknown_repair',
              riskClass: 'ask',
              input: {
                summary: 'The investigation found the build failure. '.repeat(40),
                changes: ['DNS helper'],
              },
            },
          ],
        }),
      ],
      projects: [project()],
      now: NOW,
    });
    expect(item?.title).toBe('Review request');
    expect(item?.message).toMatch(/^The investigation/);
    expect(item?.message?.length).toBeLessThanOrEqual(240);
    expect(item?.lines).toBeUndefined();
    expect(item).not.toHaveProperty('request');
    expect(item?.actions).toEqual([
      { kind: 'open_session', label: 'Review', sessionId: 'firewall' },
    ]);
  });

  it('never offers a generic Allow for a package install', () => {
    const [item] = inboxItems({
      sessions: [
        session('deps', {
          status: 'awaiting_input',
          permissionAwaitingInput: true,
          pendingPermissions: ['t1'],
          pendingPermissionRequests: [
            { toolUseId: 't1', tool: 'verity_package_install', riskClass: 'ask', input: {} },
          ],
        }),
      ],
      projects: [project()],
      now: NOW,
    });
    expect(labels(item)).toEqual(['Review']);
  });

  it('offers Resume only while the session can still take a turn', () => {
    const items = inboxItems({
      sessions: [
        session('ok', { status: 'crashed', resumable: true }),
        session('gone', { status: 'crashed', resumable: false }),
      ],
      projects: [project()],
      now: NOW,
    });
    expect(items.map(labels)).toEqual([['Resume', 'Open'], ['Open']]);
  });

  it('asks for a mockup review only while the round waits, keyed per round', () => {
    const screen = (name: string, verdict: 'open' | 'approved' | 'discarded') => ({
      name,
      attachment: 'a'.repeat(64),
      mediaType: 'image/png',
      width: 1,
      height: 1,
      verdict,
    });
    const waiting = session('w', {
      mockupReview: {
        state: 'pending',
        revision: 2,
        screens: [screen('Home', 'approved'), screen('Spec', 'open')],
      },
    });
    const [item] = inboxItems({ sessions: [waiting], projects: [project()], now: NOW });
    // A dismissed round must come back once the agent presents a revised one.
    expect(item).toMatchObject({ kind: 'mockup_review', key: 'mockups:w:2', tone: 'action' });
    expect(item?.mockups?.map((entry) => entry.name)).toEqual(['Home', 'Spec']);
    for (const activity of [{ status: 'running' as const }, { backgroundWorking: true }]) {
      const working = { ...waiting, ...activity };
      const items = inboxItems({ sessions: [working], projects: [project()], now: NOW });
      expect(sessionWorkSections([working], items, new Set([working.sessionId]))).toEqual({
        needsYou: [],
        active: [working],
        results: [],
      });
    }
    // Every screen marked still waits for the user to say in the chat how to go on.
    const marked = session('m', {
      mockupReview: {
        state: 'pending',
        revision: 1,
        screens: [screen('Home', 'approved'), screen('Spec', 'discarded')],
      },
    });
    expect(inboxItems({ sessions: [marked], projects: [project()], now: NOW })[0]).toMatchObject({
      kind: 'mockup_review',
      title: 'Mockups reviewed',
    });
    expect(item?.actions.map((action) => action.kind)).toEqual(['review_mockups', 'open_session']);
    // An ended or revising review waits on nobody; an item would ask for nothing.
    for (const state of ['approved', 'revising'] as const)
      expect(
        inboxItems({
          sessions: [session('w', { mockupReview: { ...waiting.mockupReview!, state } })],
          projects: [project()],
          now: NOW,
        }),
      ).toEqual([]);
  });

  it('asks to review a presented plan while the session waits, keyed per revision', () => {
    const planned = (over: Partial<SessionSummary> = {}) =>
      session('p', {
        planning: 'active',
        planningRevision: 3,
        planningPresented: true,
        status: 'completed',
        ...over,
      });
    const [item] = inboxItems({ sessions: [planned()], projects: [project()], now: NOW });
    expect(item).toMatchObject({ kind: 'plan_review', tag: 'Plan', tone: 'attention' });
    // Approving needs the plan in front of the operator, so the item only opens it.
    expect(item?.actions.map((action) => action.kind)).toEqual(['open_session']);
    // Nothing to review while the agent still writes, before a plan is presented,
    // or once the round ended.
    for (const over of [
      { status: 'running' as const },
      { planningPresented: undefined },
      { planning: 'implemented' as const },
      { planning: 'discarded' as const },
    ])
      expect(inboxItems({ sessions: [planned(over)], projects: [project()], now: NOW })).toEqual(
        [],
      );
    // A dismissed plan returns once the agent presents a revision.
    const revised = inboxView({
      sessions: [planned({ planningRevision: 4, inboxDismissed: [item!.key] })],
      projects: [project()],
      now: NOW,
    });
    expect(revised.visible.map((entry) => entry.kind)).toEqual(['plan_review']);
    expect(
      inboxView({
        sessions: [planned({ inboxDismissed: [item!.key] })],
        projects: [project()],
        now: NOW,
      }).visible,
    ).toEqual([]);
    expect(inboxSummary([item!])).toBe('1 plan to review');
  });

  it('offers Merge exactly when the session’s merge button would', () => {
    const ready = inboxItems({
      sessions: [
        session('pr', {
          pr: { phase: 'open', pipeline: 'success', mergeable: true },
          pullRequest: readyPr,
        }),
      ],
      projects: [project()],
      now: NOW,
    });
    expect(ready[0]).toMatchObject({ kind: 'merge_ready', context: 'acme/website · PR #2031' });
    // The same pull request whose head Verity has no review for asks the agent instead.
    const held = inboxItems({
      sessions: [
        session('pr', {
          pr: { phase: 'open', pipeline: 'success', mergeable: true, reviewHead: 'missing' },
          pullRequest: { ...readyPr, reviewHead: 'missing' },
        }),
      ],
      projects: [project()],
      now: NOW,
    });
    expect(held.map((item) => item.kind)).toEqual(['review_missing']);
    expect(held[0]).toMatchObject({ tag: 'Review missing', tone: 'attention' });
    expect(held[0]?.actions.map((action) => action.kind)).toEqual([
      'request_review',
      'open_session',
    ]);
    expect(held[0]?.actions[0]).toMatchObject({ sessionId: 'pr', number: 2031 });
    expect((held[0]?.actions[0] as { prompt: string }).prompt).toContain('verity review run');
    expect(inboxSummary(held)).toBe('1 review missing');
    expect(ready[0]?.actions[0]).toEqual({
      kind: 'merge',
      label: 'Merge',
      sessionId: 'pr',
      number: 2031,
    });
    // A maintainer-only merge is still worth seeing, but not with a button that fails.
    const maintainer = inboxItems({
      sessions: [
        session('pr', {
          pr: { phase: 'open', pipeline: 'success', mergeable: true },
          pullRequest: { ...readyPr, viewerCanMerge: false },
        }),
      ],
      projects: [project()],
      now: NOW,
    });
    expect(labels(maintainer[0])).toEqual(['Open']);
    // Running CI is not something to act on.
    const running = inboxItems({
      sessions: [session('pr', { pr: { phase: 'open', pipeline: 'running', mergeable: null } })],
      projects: [project()],
      now: NOW,
    });
    expect(running).toEqual([]);
  });

  it('shows a meeting inside the join window until it is decided', () => {
    const at = (over: Partial<UpcomingMeeting>) =>
      inboxItems({ sessions: [], projects: [], meetings: [meeting(over)], now: NOW });
    expect(labels(at({})[0])).toEqual(['Join with Verity', 'Skip']);
    // In person has no session to record into from Home yet.
    expect(at({ provider: null })).toEqual([]);
    expect(at({ startsAt: NOW + MEETING_LEAD_MS + 60_000 })).toEqual([]);
    // Joined meetings belong to the overlay; ended ones to nobody.
    expect(at({ decision: 'joined' })).toEqual([]);
    expect(at({ startsAt: NOW - 70 * 60_000, endsAt: NOW - 1 })).toEqual([]);
  });

  it('reports one health item per project, repair first', () => {
    const items = inboxItems({
      sessions: [],
      projects: [
        project({ id: 'broken', state: 'failed', provisionError: 'Image pull failed' }),
        project({ id: 'scan', vulnerabilitySummary: { count: 4, critical: 1, high: 2 } }),
        project({ id: 'minor', vulnerabilitySummary: { count: 3, critical: 0, high: 0 } }),
        project({ id: 'archived', archived: true, state: 'failed' }),
      ],
      now: NOW,
    });
    expect(items.map((item) => [item.projectId, item.tag])).toEqual([
      ['broken', 'Repair'],
      ['scan', 'Vulnerabilities'],
    ]);
    expect(items[0]?.actions[0]).toEqual({
      kind: 'repair_project',
      label: 'Repair',
      projectId: 'broken',
    });
    expect(items[1]?.actions).toEqual([
      { kind: 'open_project', label: 'Open', projectId: 'scan', vulnerabilities: true },
    ]);
  });

  // The repair route needs Manage; a member without it would press Repair and be refused.
  it('leaves the repair of a broken project to those who manage it', () => {
    const [item] = inboxItems({
      sessions: [],
      projects: [
        project({
          id: 'broken',
          state: 'failed',
          viewer: {
            canExecute: true,
            canCode: true,
            canManage: false,
            isAdministrator: false,
            canDelete: false,
          },
        }),
      ],
      now: NOW,
    });
    expect(item?.tag).toBe('Repair');
    expect(item?.actions.map((action) => action.kind)).toEqual(['open_project']);
  });

  it('orders time-bound and blocking items first, newest first within a kind', () => {
    const items = inboxItems({
      sessions: [
        session('older-q', {
          lastActivityAt: NOW - 600_000,
          openChoices: { options: [{ label: 'A' }] },
        }),
        session('newer-q', {
          lastActivityAt: NOW - 60_000,
          openChoices: { options: [{ label: 'B' }] },
        }),
        session('crash', { status: 'crashed' }),
        session('perm', {
          status: 'awaiting_input',
          permissionAwaitingInput: true,
          pendingPermissions: ['t'],
          pendingPermissionRequests: [
            { toolUseId: 't', tool: 'WebFetch', riskClass: 'ask', input: {} },
          ],
        }),
      ],
      projects: [project()],
      meetings: [meeting()],
      now: NOW,
    });
    expect(items.map((item) => item.sessionId ?? item.kind)).toEqual([
      'meeting',
      'perm',
      'newer-q',
      'older-q',
      'crash',
    ]);
    expect(inboxSummary(items)).toBe(
      '1 meeting soon · 1 permission · 2 questions · 1 crashed session',
    );
  });

  it('drops an item once its source no longer reports it', () => {
    const asked = session('form', { openChoices: { options: [{ label: 'Zod' }] } });
    expect(inboxItems({ sessions: [asked], projects: [project()], now: NOW })).toHaveLength(1);
    const answered = { ...asked, openChoices: undefined, status: 'running' as const };
    expect(inboxItems({ sessions: [answered], projects: [project()], now: NOW })).toEqual([]);
  });

  it('leaves out sessions of archived projects', () => {
    const items = inboxItems({
      sessions: [session('old', { status: 'crashed' })],
      projects: [project({ archived: true })],
      now: NOW,
    });
    expect(items).toEqual([]);
  });
});

describe('inboxView', () => {
  const asking = (over: Partial<SessionSummary> = {}) =>
    session('s1', {
      status: 'awaiting_input',
      openChoices: { question: 'Ship it?', options: [{ label: 'Yes' }] },
      ...over,
    });

  it('hides dismissed items and keeps them apart for restoring', () => {
    const open = inboxView({ sessions: [asking({ inboxDismissed: [] })], projects: [], now: NOW });
    expect(open.visible).toHaveLength(1);
    expect(open.visible[0]?.dismiss).toBe('session');
    const key = open.visible[0]!.key;
    const view = inboxView({
      sessions: [asking({ inboxDismissed: [key] })],
      projects: [],
      now: NOW,
    });
    expect(view.visible).toEqual([]);
    expect(view.hidden.map((item) => item.key)).toEqual([key]);
    // The line above Home counts only what it shows.
    expect(inboxSummary(view.visible)).toBe('Nothing needs you right now.');
  });

  it('offers no X against a server that cannot keep the dismissal', () => {
    const [item] = inboxView({ sessions: [asking()], projects: [], now: NOW }).visible;
    expect(item?.dismiss).toBeUndefined();
    // A meeting's X is its Skip, which every server already stores.
    const [call] = inboxView({
      sessions: [],
      projects: [],
      meetings: [meeting()],
      now: NOW,
    }).visible;
    expect(call?.dismiss).toBe('meeting');
  });

  it('brings a dismissed pull request back with a new commit', () => {
    const pr = (headSha: string) =>
      session('pr', {
        pr: { phase: 'open', pipeline: 'success', mergeable: true },
        pullRequest: { ...readyPr, headSha },
      });
    const [first] = inboxItems({ sessions: [pr('aaa')], projects: [project()], now: NOW });
    const view = inboxView({
      sessions: [{ ...pr('bbb'), inboxDismissed: [first!.key] }],
      projects: [project()],
      now: NOW,
    });
    expect(view.visible).toHaveLength(1);
    expect(view.hidden).toEqual([]);
  });

  it('brings a dismissed project problem back when the project breaks again', () => {
    const broken = (stateChangedAt: string) =>
      project({ state: 'failed', provisionError: 'Image pull failed', stateChangedAt });
    const [first] = inboxItems({
      sessions: [],
      projects: [broken('2026-11-03T08:00:00Z')],
      now: NOW,
    });
    expect(first?.key.startsWith('health:p1:')).toBe(true);
    const again = inboxView({
      sessions: [],
      projects: [{ ...broken('2026-11-03T09:30:00Z'), inboxDismissed: [first!.key] }],
      now: NOW,
    });
    expect(again.visible.map((item) => item.dismiss)).toEqual(['project']);
  });

  it('keeps a dismissed vulnerability hidden across sleep and wake', () => {
    const vulnerable = (stateChangedAt: string) =>
      project({ stateChangedAt, vulnerabilitySummary: { count: 1, critical: 1, high: 0 } });
    const [first] = inboxItems({
      sessions: [],
      projects: [vulnerable('2026-11-03T08:00:00Z')],
      now: NOW,
    });
    expect(first).toBeDefined();
    const woke = inboxView({
      sessions: [],
      projects: [{ ...vulnerable('2026-11-03T09:30:00Z'), inboxDismissed: [first!.key] }],
      now: NOW,
    });
    expect(woke.visible).toEqual([]);
  });
});

describe('requests addressed to someone else', () => {
  // Home and the project overview list what the requester has to answer. Showing a
  // colleague's question there would invite answering on their behalf.
  const asking = (over: Partial<SessionSummary> = {}) =>
    session('s1', {
      status: 'awaiting_input',
      openChoices: { question: 'Which color?', options: [{ label: 'Red' }, { label: 'Blue' }] },
      planning: 'active',
      planningPresented: true,
      pendingPermissions: ['secret', 'bash'],
      pendingPermissionRequests: [
        { toolUseId: 'secret', tool: 'verity_secret_run', riskClass: 'ask', input: {} },
        { toolUseId: 'bash', tool: 'Bash', riskClass: 'ask', input: { command: 'ls' } },
      ],
      ...over,
    });
  const kinds = (s: SessionSummary) =>
    inboxItems({ sessions: [s], projects: [], now: NOW }).map((item) => item.key.split(':')[0]);

  it('keeps every request when the server does not address them', () => {
    expect(kinds(asking())).toEqual(['permission', 'permission', 'question', 'plan']);
  });

  it('leaves out requests for someone else but keeps a prompt sent to the requester', () => {
    const s = asking({
      addressedToViewer: false,
      pendingPermissionRequests: [
        {
          toolUseId: 'secret',
          tool: 'verity_secret_run',
          riskClass: 'ask',
          input: {},
          addressedToViewer: true,
        },
        {
          toolUseId: 'bash',
          tool: 'Bash',
          riskClass: 'ask',
          input: { command: 'ls' },
          addressedToViewer: false,
        },
      ],
    });
    expect(inboxItems({ sessions: [s], projects: [], now: NOW }).map((item) => item.key)).toEqual([
      'permission:s1:secret',
    ]);
  });

  it('leaves out mockups and an unstructured question for someone else', () => {
    const waiting = (addressedToViewer?: boolean) => [
      session('mockups', {
        mockupReview: {
          state: 'pending',
          revision: 1,
          screens: [
            {
              name: 'Home',
              attachment: 'a'.repeat(64),
              mediaType: 'image/png',
              width: 1,
              height: 1,
              verdict: 'open',
            },
          ],
        },
        ...(addressedToViewer === undefined ? {} : { addressedToViewer }),
      }),
      // Awaiting an answer in prose, without a choices block.
      session('prose', {
        status: 'awaiting_input',
        ...(addressedToViewer === undefined ? {} : { addressedToViewer }),
      }),
    ];
    const keys = (sessions: SessionSummary[]) =>
      inboxItems({ sessions, projects: [], now: NOW })
        .map((item) => item.key)
        .sort();
    expect(keys(waiting(true))).toEqual(['mockups:mockups:1', 'question:prose']);
    expect(keys(waiting(false))).toEqual([]);
  });
});

describe('submitted changes', () => {
  const submitted = (over: Record<string, unknown> = {}) =>
    session('s1', {
      changeSubmission: {
        status: 'waiting',
        submittedBy: { id: 'mara', name: 'Mara' },
        submittedAt: 5,
        addressedToViewer: true,
        ...over,
      },
    });
  const items = (s: SessionSummary) => inboxItems({ sessions: [s], projects: [], now: NOW });

  it('asks a member with Code to check them', () => {
    expect(items(submitted())).toEqual([
      expect.objectContaining({
        key: 'code_review:s1:5',
        kind: 'code_review',
        tag: 'Code review',
        title: 'Mara submitted changes',
        message: 'Check them and add them to the project.',
      }),
    ]);
    expect(items(submitted({ checker: { id: 'alex' } }))[0]?.message).toBe(
      'You are checking them.',
    );
  });

  // The server addresses a submission to whoever checks it; without that flag
  // (no accounts, an older server) there is nobody else to hand changes to.
  it('stays away from others and from added changes', () => {
    expect(items(submitted({ addressedToViewer: false }))).toEqual([]);
    expect(items(submitted({ addressedToViewer: undefined }))).toEqual([]);
    expect(items(submitted({ status: 'added' }))).toEqual([]);
    expect(items(submitted({ status: 'adding' }))).toEqual([]);
  });
});

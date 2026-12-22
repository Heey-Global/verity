import Fastify from 'fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assistantConversationSchema,
  ASSISTANT_HANDOFF_DECLINED,
  assistantMessagePrompt,
  type AgentEvent,
  type AssistantConversation,
} from '@verity/events';
import type { SequencedEvent } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';

import {
  attachHandoffResults,
  projectAssistantConversation,
  type AssistantSessionFacts,
} from './assistant-conversation.js';
import {
  registerAssistantConversationRoutes,
  type AssistantConversationRouteDeps,
  type AssistantDispatchResult,
} from './assistant-conversation-routes.js';

const idle: AssistantSessionFacts = {
  status: 'completed',
  busy: false,
  choicesOpen: false,
  approvals: [],
};

function sequenced(events: AgentEvent[], from = 1): SequencedEvent[] {
  return events.map((event, index) => ({ seq: from + index, ts: 1_000 + index, event }));
}

const choices: AgentEvent = {
  t: 'choices',
  question: 'Which client?',
  options: [{ label: 'Hansen', recommended: true }, { label: 'Müller' }],
};

describe('assistant conversation projection', () => {
  it('shows what the user said, what Verity filed and what she replied', () => {
    const projection = projectAssistantConversation(
      sequenced([
        {
          t: 'prompt',
          text: assistantMessagePrompt('Remember the Hansen offer', {
            device: 'watch',
            input: 'voice',
            project: 'team/site',
          }),
          initiatedBy: { userId: 'u1' },
        },
        { t: 'text', delta: 'Filing ' },
        {
          t: 'tool_call',
          id: 'call-1',
          name: 'mcp__verity__verity_assistant',
          input: { action: 'add_task', projectId: 'p1', title: 'Update Hansen offer' },
        },
        { t: 'tool_result', id: 'call-1', output: '{}', isError: false },
        {
          t: 'tool_call',
          id: 'call-2',
          name: 'verity_session_handoff',
          input: {
            target: { newSession: { project: 'team/site' } },
            title: 'Research Hansen',
            briefing: 'b',
          },
        },
        { t: 'tool_result', id: 'call-2', output: 'refused', isError: true },
        { t: 'text', delta: 'Saved.' },
      ]),
      idle,
    );
    expect(projection.items).toEqual([
      // The device and project line is context for Verity, not the user's words.
      {
        kind: 'message',
        id: 'm-1',
        at: 1_000,
        text: 'Remember the Hansen offer',
        timing: { firstMs: 1 },
      },
      { kind: 'reply', id: 'r-2', at: 1_001, text: 'Filing' },
      {
        kind: 'task',
        id: 't-3',
        at: 1_002,
        title: 'Update Hansen offer',
        projectId: 'p1',
        state: 'saved',
      },
      {
        kind: 'assignment',
        id: 't-5',
        at: 1_004,
        title: 'Research Hansen',
        project: 'team/site',
        state: 'failed',
      },
      { kind: 'reply', id: 'r-7', at: 1_006, text: 'Saved.' },
    ]);
    expect(projection).toMatchObject({ revision: 7, state: 'idle', question: null });
  });

  it('shows a meeting Verity prepared or joined, and only her listing call is hidden', () => {
    const projection = projectAssistantConversation(
      sequenced([
        { t: 'prompt', text: 'Join my next meeting' },
        {
          t: 'tool_call',
          id: 'list',
          name: 'mcp__verity__verity_assistant',
          input: { action: 'meetings' },
        },
        { t: 'tool_result', id: 'list', output: '{}', isError: false },
        {
          t: 'tool_call',
          id: 'prep',
          name: 'mcp__verity__verity_assistant',
          input: { action: 'prepare_meeting', mode: 'in_person', title: 'Standup' },
        },
        { t: 'tool_result', id: 'prep', output: '{}', isError: false },
        {
          t: 'tool_call',
          id: 'join',
          name: 'verity_assistant',
          input: { action: 'join_meeting', eventKey: 'ev-1', title: 'Hansen call' },
        },
        { t: 'tool_result', id: 'join', output: 'starts later', isError: true },
      ]),
      idle,
    );
    expect(projection.items.slice(1)).toEqual([
      {
        kind: 'meeting',
        id: 't-4',
        at: 1_003,
        action: 'prepare',
        mode: 'in_person',
        eventKey: null,
        title: 'Standup',
        state: 'ready',
      },
      {
        kind: 'meeting',
        id: 't-6',
        at: 1_005,
        action: 'join',
        mode: 'online',
        eventKey: 'ev-1',
        title: 'Hansen call',
        state: 'failed',
      },
    ]);
    // Devices read the projection through this schema; a card it rejected would vanish.
    expect(
      assistantConversationSchema.parse({
        availability: 'ready',
        sessionId: 'assistant',
        ...projection,
      }).items,
    ).toEqual(projection.items);
  });

  it('keeps the conversation readable when a newer server sends an unknown item', () => {
    const read = assistantConversationSchema.parse({
      availability: 'ready',
      sessionId: 'assistant',
      revision: 2,
      state: 'idle',
      items: [
        { kind: 'hologram', id: 'x-1', at: 1 },
        { kind: 'reply', id: 'r-2', at: 2, text: 'Done.' },
      ],
      question: null,
      approvals: [],
    });
    expect(read.items).toEqual([{ kind: 'reply', id: 'r-2', at: 2, text: 'Done.' }]);
  });

  it('offers the open question under an id that names its event', () => {
    const events = sequenced([
      { t: 'prompt', text: 'Set up the new client' },
      {
        t: 'text',
        delta: 'Which one?\n\n```verity:choices\n{"options":[{"label":"Hansen"}]}\n```',
      },
      choices,
    ]);
    const open = projectAssistantConversation(events, { ...idle, choicesOpen: true });
    expect(open.state).toBe('needs_you');
    expect(open.question).toEqual({
      id: 'q-3',
      question: 'Which client?',
      options: [{ label: 'Hansen', recommended: true }, { label: 'Müller' }],
      multiSelect: false,
    });
    // The machine block never reaches a device as prose.
    expect(open.items.at(-1)).toMatchObject({ kind: 'reply', text: 'Which one?' });
    // Answered (the summary no longer reports it): no question, whatever the log holds.
    expect(projectAssistantConversation(events, idle).question).toBeNull();
  });

  it('reports work, approvals and failures as the conversation state', () => {
    const events = sequenced([{ t: 'prompt', text: 'Draft a reply' }]);
    expect(projectAssistantConversation(events, { ...idle, busy: true }).state).toBe('working');
    expect(
      projectAssistantConversation(events, {
        ...idle,
        busy: true,
        approvals: [{ toolUseId: 'perm-1', tool: 'verity_gmail' }],
      }),
    ).toMatchObject({ state: 'needs_you', approvals: [{ id: 'perm-1', tool: 'verity_gmail' }] });
    const failed = projectAssistantConversation(
      sequenced([
        ...[{ t: 'prompt', text: 'x' } as AgentEvent],
        { t: 'error', kind: 'spawn', message: 'Agent stopped' },
      ]),
      idle,
    );
    expect(failed.state).toBe('failed');
    expect(failed.items.at(-1)).toMatchObject({ kind: 'error', text: 'Agent stopped' });
  });

  it('times each message to the first reaction and the end of its turn', () => {
    const events: SequencedEvent[] = [
      { seq: 1, ts: 10_000, event: { t: 'prompt', text: 'What is open?' } },
      // A subagent's text is not something the user sees.
      { seq: 2, ts: 10_400, event: { t: 'text', delta: 'x', parentToolId: 'task-1' } },
      {
        seq: 3,
        ts: 11_200,
        event: { t: 'tool_call', id: 'c', name: 'verity_tasks', input: {} },
      },
      { seq: 4, ts: 12_000, event: { t: 'text', delta: 'Two offers.' } },
      {
        seq: 5,
        ts: 13_500,
        event: {
          t: 'result',
          stopReason: 'end_turn',
          usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 },
        },
      },
      { seq: 6, ts: 20_000, event: { t: 'prompt', text: 'And Hansen?' } },
    ];
    const { items } = projectAssistantConversation(events, idle);
    expect(items[0]).toMatchObject({ timing: { firstMs: 1_200, doneMs: 3_500 } });
    expect(items.at(-1)).toMatchObject({ kind: 'message', text: 'And Hansen?' });
    expect(items.at(-1)).not.toHaveProperty('timing');
  });

  it('shows what was attached to a message as stored refs, without inline bytes', () => {
    const projection = projectAssistantConversation(
      sequenced([
        {
          t: 'prompt',
          text: assistantMessagePrompt('', { device: 'phone', input: 'text' }),
          attachments: [
            { kind: 'image', mediaType: 'image/png', id: 'a'.repeat(64) },
            {
              kind: 'file',
              mediaType: 'application/pdf',
              fileName: 'Lease.pdf',
              id: 'b'.repeat(64),
            },
            // An event from before blob storage: its bytes would ride along on every read.
            { kind: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
          ],
        },
      ]),
      idle,
    );
    // A photo sent without a caption is still something the user said.
    expect(projection.items).toEqual([
      {
        kind: 'message',
        id: 'm-1',
        at: 1_000,
        text: '',
        attachments: [
          { kind: 'image', mediaType: 'image/png', id: 'a'.repeat(64) },
          { kind: 'file', mediaType: 'application/pdf', fileName: 'Lease.pdf', id: 'b'.repeat(64) },
        ],
      },
    ]);
    expect(
      assistantConversationSchema.parse({
        ...projection,
        availability: 'ready',
        sessionId: 'assistant',
      }).items,
    ).toEqual(projection.items);
  });

  it('leaves out messages from linked sessions and keeps only the newest items', () => {
    const events = sequenced([
      {
        t: 'prompt',
        text: 'from a peer',
        peer: { sessionId: 's', projectId: 'p', label: 'l', message: 'm' },
      },
      ...Array.from({ length: 5 }, (_, i): AgentEvent => ({ t: 'prompt', text: `n${String(i)}` })),
    ]);
    const projection = projectAssistantConversation(events, idle, 3);
    expect(projection.items.map((item) => (item.kind === 'message' ? item.text : ''))).toEqual([
      'n2',
      'n3',
      'n4',
    ]);
  });
});

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await truncateAll(ctx.db);
  await ctx.store.upsertProject({
    id: 'site',
    owner: 'team',
    repo: 'site',
    containerName: 'site',
    state: 'active',
  });
});

function server(options: { admin?: boolean } = {}) {
  vi.spyOn(ctx.store, 'isActiveAdministrator').mockResolvedValue(options.admin ?? true);
  const app = Fastify();
  app.addHook('preHandler', async (request) => {
    request.localUserId = 'u1';
  });
  const log: AgentEvent[] = [];
  const listeners = new Set<() => void>();
  /** Appends like the session pipeline: persist, then publish. */
  const emit = (event: AgentEvent) => {
    log.push(event);
    for (const listener of listeners) listener();
  };
  let facts: AssistantSessionFacts = idle;
  const dispatch = vi.fn<AssistantConversationRouteDeps['dispatch']>(
    async (_id, prompt): Promise<AssistantDispatchResult> => {
      emit({ t: 'prompt', text: prompt });
      return { ok: true };
    },
  );
  registerAssistantConversationRoutes(app, ctx.store, {
    sessionExists: async (id) => (await ctx.store.getSession(id)) !== undefined,
    recentEvents: async () => sequenced(log),
    facts: async () => facts,
    subscribe: (_id, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    projects: async () => [{ projectId: 'site', name: 'team/site', mode: 'delegate' }],
    dispatch,
  });
  return {
    app,
    log,
    emit,
    listeners,
    dispatch,
    setFacts: (next: AssistantSessionFacts) => {
      facts = next;
    },
  };
}

async function enable() {
  await ctx.store.createSession({ sessionId: 'assistant', worktree: '/a', model: 'm' });
  await ctx.store.assistant.configure(true, 'u1');
  await ctx.store.assistant.session('assistant');
}

const message = {
  requestId: 'req-00000001',
  text: 'Remember the Hansen offer',
  input: 'voice',
  device: 'watch',
  projectId: 'site',
} as const;

describe('assistant conversation routes', () => {
  it('reads a full briefing only while the matching approval is pending', async () => {
    await enable();
    const { app, emit, setFacts } = server();
    const input = {
      title: 'Update the site',
      target: { newSession: { project: 'site' } },
      briefing: 'Full briefing '.repeat(1_000),
    };
    vi.spyOn(ctx.store, 'getEventsBeforeSeq').mockResolvedValue({
      events: sequenced([
        { t: 'permission', id: 'perm', tool: 'verity_session_handoff', input, riskClass: 'ask' },
      ]),
      hasMore: false,
    });
    try {
      setFacts({ ...idle, approvals: [{ toolUseId: 'perm', tool: 'verity_session_handoff' }] });
      emit({
        t: 'permission',
        id: 'perm',
        tool: 'verity_session_handoff',
        input,
        riskClass: 'ask',
      });
      const conversation = await app.inject({ url: '/assistant/conversation' });
      expect(conversation.json<AssistantConversation>().items).toEqual([
        expect.objectContaining({
          kind: 'assignment',
          approvalId: 'perm',
          title: 'Update the site',
          project: 'site',
        }),
      ]);
      const url = '/assistant/conversation/approvals/perm';
      const response = await app.inject({ url });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ input });
      expect(
        (await app.inject({ url: '/assistant/conversation/approvals/other' })).statusCode,
      ).toBe(404);
      setFacts(idle);
      expect((await app.inject({ url })).statusCode).toBe(404);
      vi.spyOn(ctx.store, 'isActiveAdministrator').mockResolvedValue(false);
      expect((await app.inject({ url })).statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('keeps the conversation with administrators, like the assistant itself', async () => {
    await enable();
    const { app, dispatch } = server({ admin: false });
    try {
      expect((await app.inject({ url: '/assistant/conversation' })).statusCode).toBe(403);
      const sent = await app.inject({
        method: 'POST',
        url: '/assistant/conversation/messages',
        payload: message,
      });
      expect(sent.statusCode).toBe(403);
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('reports a switched-off assistant instead of filing the note as a task', async () => {
    const { app, dispatch } = server();
    try {
      const read = await app.inject({ url: '/assistant/conversation' });
      expect(assistantConversationSchema.parse(read.json())).toMatchObject({
        availability: 'disabled',
        items: [],
      });
      const sent = await app.inject({
        method: 'POST',
        url: '/assistant/conversation/messages',
        payload: message,
      });
      expect(sent.statusCode).toBe(409);
      expect(sent.json()).toMatchObject({ code: 'disabled' });
      expect(dispatch).not.toHaveBeenCalled();
      // No silent fallback: nothing is filed when Verity cannot take the note.
      const tasks = await sql<{ n: number }>`select count(*)::int as n from tasks`.execute(ctx.db);
      expect(tasks.rows[0]?.n).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('delivers a message once however often a device replays it', async () => {
    await enable();
    const { app, dispatch, log } = server();
    try {
      const send = () =>
        app.inject({ method: 'POST', url: '/assistant/conversation/messages', payload: message });
      expect((await send()).json()).toEqual({ requestId: message.requestId, delivered: true });
      expect((await send()).json()).toEqual({ requestId: message.requestId, delivered: false });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0]![2]).toEqual({ userId: 'u1', requestId: message.requestId });
      expect(log[0]).toMatchObject({
        text: expect.stringContaining(
          'Apple Watch, dictated, while project "team/site" was open. ' +
            'Projects you may use: "team/site" (id site, delegate).',
        ),
      });
      const read = assistantConversationSchema.parse(
        (await app.inject({ url: '/assistant/conversation' })).json(),
      );
      expect(read).toMatchObject({
        availability: 'ready',
        sessionId: 'assistant',
        items: [{ kind: 'message', text: 'Remember the Hansen offer' }],
      });
    } finally {
      await app.close();
    }
  });

  it('refuses a request id reused for an answer instead of reporting it delivered', async () => {
    await enable();
    const { app, log, setFacts } = server();
    try {
      log.push({ t: 'prompt', text: 'Set up the new client' }, choices);
      setFacts({ ...idle, choicesOpen: true });
      await app.inject({
        method: 'POST',
        url: '/assistant/conversation/messages',
        payload: message,
      });
      const reused = await app.inject({
        method: 'POST',
        url: '/assistant/conversation/answers',
        payload: {
          requestId: message.requestId,
          questionId: 'q-2',
          labels: ['Hansen'],
          device: 'watch',
        },
      });
      expect(reused.json()).toMatchObject({ code: 'conflict' });
    } finally {
      await app.close();
    }
  });

  it('hands photos and files to the turn once, even when the device replays them', async () => {
    await enable();
    const { app, dispatch } = server();
    try {
      const attachments = [
        { kind: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
        { kind: 'file', mediaType: 'application/pdf', fileName: 'Lease.pdf', data: 'JVBERi0=' },
      ];
      const send = () =>
        app.inject({
          method: 'POST',
          url: '/assistant/conversation/messages',
          // Attachments alone are a message: a photo needs no caption.
          payload: { ...message, text: '', attachments },
        });
      expect((await send()).json()).toEqual({ requestId: message.requestId, delivered: true });
      expect((await send()).json()).toEqual({ requestId: message.requestId, delivered: false });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0]![2]).toEqual({
        userId: 'u1',
        requestId: message.requestId,
        attachments,
      });
    } finally {
      await app.close();
    }
  });

  it('names a refused attachment and sends nothing, as a session turn does', async () => {
    await enable();
    const { app, dispatch } = server();
    try {
      const refused = await app.inject({
        method: 'POST',
        url: '/assistant/conversation/messages',
        payload: {
          ...message,
          attachments: [
            { kind: 'file', mediaType: 'application/pdf', fileName: 'Lease.pdf', data: '' },
          ],
        },
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toMatchObject({
        code: 'invalidAttachments',
        attachments: [{ index: 0, fileName: 'Lease.pdf', reason: 'is empty' }],
      });
      // Neither text nor attachments. A bare 400 would tell the app this server
      // predates attachments, so every refusal here carries a code.
      const empty = await app.inject({
        method: 'POST',
        url: '/assistant/conversation/messages',
        payload: { ...message, text: ' ' },
      });
      expect(empty.statusCode).toBe(400);
      expect(empty.json()).toMatchObject({ code: 'invalidMessage' });
      const tooMany = await app.inject({
        method: 'POST',
        url: '/assistant/conversation/messages',
        payload: {
          ...message,
          attachments: Array.from({ length: 9 }, () => ({
            kind: 'image',
            mediaType: 'image/png',
            data: 'iVBORw0KGgo=',
          })),
        },
      });
      expect(tooMany.statusCode).toBe(400);
      expect(tooMany.json()).toMatchObject({ code: 'invalidAttachments' });
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('lets a refused delivery be retried under the same id', async () => {
    await enable();
    const { app, dispatch } = server();
    try {
      dispatch.mockResolvedValueOnce({ ok: false, status: 429, error: 'busy' });
      const send = () =>
        app.inject({ method: 'POST', url: '/assistant/conversation/messages', payload: message });
      expect((await send()).statusCode).toBe(429);
      expect((await send()).json()).toEqual({ requestId: message.requestId, delivered: true });
    } finally {
      await app.close();
    }
  });

  it('accepts one answer per question and refuses stale or invented ones', async () => {
    await enable();
    const { app, dispatch, log, setFacts } = server();
    try {
      log.push({ t: 'prompt', text: 'Set up the new client' }, choices);
      setFacts({ ...idle, choicesOpen: true });
      const conversation = (
        await app.inject({ url: '/assistant/conversation' })
      ).json<AssistantConversation>();
      expect(conversation.question?.id).toBe('q-2');
      const answer = (requestId: string, labels: string[], questionId = 'q-2') =>
        app.inject({
          method: 'POST',
          url: '/assistant/conversation/answers',
          payload: { requestId, questionId, labels, device: 'watch' },
        });

      expect((await answer('watch-0001', ['Schmidt'])).statusCode).toBe(400);
      expect((await answer('watch-0001', ['Hansen', 'Müller'])).statusCode).toBe(400);
      expect((await answer('watch-0001', ['Hansen'], 'q-1')).json()).toMatchObject({
        code: 'stale_question',
      });
      expect((await answer('watch-0001', ['Hansen'])).statusCode).toBe(202);
      expect(log.at(-1)).toEqual({ t: 'prompt', text: 'Hansen' });
      // The phone answered the same question at the same moment.
      expect((await answer('phone-00001', ['Müller'])).json()).toMatchObject({ code: 'answered' });
      // The Watch replays its own answer after the question closed: still its success.
      setFacts(idle);
      expect((await answer('watch-0001', ['Hansen'])).json()).toEqual({
        requestId: 'watch-0001',
        delivered: false,
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('holds a read until Verity writes, then answers with the change', async () => {
    await enable();
    const { app, emit, listeners } = server();
    try {
      emit({ t: 'prompt', text: 'What is open?' });
      const pending = app.inject({ url: '/assistant/conversation?after=1&waitMs=20000' });
      await vi.waitFor(() => expect(listeners.size).toBe(1));
      emit({ t: 'text', delta: 'Two ' });
      emit({ t: 'text', delta: 'offers.' });
      const read = assistantConversationSchema.parse((await pending).json());
      expect(read.revision).toBe(3);
      expect(read.items.at(-1)).toMatchObject({ kind: 'reply', text: 'Two offers.' });
      expect(listeners.size).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('answers a read at once when the device is behind, and unchanged after the wait', async () => {
    await enable();
    const { app, emit } = server();
    try {
      emit({ t: 'prompt', text: 'What is open?' });
      const started = Date.now();
      const behind = await app.inject({ url: '/assistant/conversation?after=0&waitMs=20000' });
      expect(behind.headers['server-timing']).toBe('assistant-wait;dur=0.00');
      expect(behind.json<AssistantConversation>().revision).toBe(1);
      expect(Date.now() - started).toBeLessThan(5_000);
      const unchanged = await app.inject({ url: '/assistant/conversation?after=1&waitMs=50' });
      const wait = String(unchanged.headers['server-timing']).match(
        /^assistant-wait;dur=(\d+\.\d+)$/u,
      );
      expect(Number(wait?.[1])).toBeGreaterThanOrEqual(40);
      expect(unchanged.json<AssistantConversation>().revision).toBe(1);
    } finally {
      await app.close();
    }
  });
});

describe('assistant handoff cards', () => {
  const handoff = (id: string, title: string): AgentEvent => ({
    t: 'tool_call',
    id,
    name: 'mcp__verity__verity_session_handoff',
    input: { target: { sessionId: 't1' }, title, briefing: 'b' },
  });

  it('learns the target from either result shape and answers only the newest card', () => {
    const { items } = projectAssistantConversation(
      sequenced([
        handoff('h1', 'First'),
        {
          t: 'tool_result',
          id: 'h1',
          // A nested sessionId must not be taken for the target.
          output: JSON.stringify({ meta: { sessionId: 'x' }, sessionId: 't1', queued: false }),
          isError: false,
        },
        handoff('h2', 'Second'),
        {
          t: 'tool_result',
          id: 'h2',
          output: [{ type: 'text', text: JSON.stringify({ sessionId: 't1', queued: true }) }],
          isError: false,
        },
      ]),
      idle,
    );
    attachHandoffResults(items, [
      {
        target_session_id: 't1',
        delivered: true,
        summary: 'Excluded.',
        blocker: null,
        at: new Date(5_000),
      },
      {
        target_session_id: 'not-shown',
        delivered: true,
        summary: 'x',
        blocker: null,
        at: new Date(5_000),
      },
    ]);
    expect(items).toEqual([
      expect.objectContaining({ title: 'First', state: 'sent', sessionId: 't1' }),
      expect.objectContaining({
        title: 'Second',
        sessionId: 't1',
        queued: true,
        result: { delivered: true, summary: 'Excluded.', at: 5_000 },
      }),
    ]);
    expect(items[0]).not.toHaveProperty('result');
  });

  it('resolves an approved session ID on the same card before and after delivery', async () => {
    await enable();
    await ctx.store.upsertProject({
      id: 'site',
      owner: 'team',
      repo: 'site',
      containerName: 'site',
      state: 'active',
    });
    await ctx.store.renameProject('site', 'Heey OCR');
    await ctx.store.upsertProject({
      id: 'outside',
      owner: 'team',
      repo: 'outside',
      containerName: 'outside',
      state: 'active',
    });
    await ctx.store.renameProject('outside', 'Heey OCR');
    await ctx.store.createSession({
      sessionId: 'private-release',
      worktree: '/private-release',
      model: 'm',
      projectId: 'outside',
      name: 'Private release',
    });
    await ctx.store.createSession({
      sessionId: 'release',
      worktree: '/release',
      model: 'm',
      projectId: 'site',
      name: 'Resolve conflict in PR #826',
    });
    const input = {
      target: { sessionId: 'release' },
      title: 'Handle release conflicts',
      briefing: 'Check the release PRs.',
    };
    const tool = 'verity_session_handoff';
    const { app, emit, setFacts } = server();
    try {
      emit({ t: 'tool_call', id: 'call', name: tool, input });
      emit({ t: 'permission', id: 'approval', tool, input, riskClass: 'ask' });
      emit({
        t: 'permission',
        id: 'other-approval',
        tool,
        input: { ...input, target: { sessionId: 'private-release' } },
        riskClass: 'ask',
      });
      setFacts({
        ...idle,
        approvals: [
          { toolUseId: 'approval', tool },
          { toolUseId: 'other-approval', tool },
        ],
      });
      const read = async () =>
        (await app.inject({ url: '/assistant/conversation' })).json<AssistantConversation>();
      const names = {
        project: 'Heey OCR',
        projectRef: 'team/site',
        sessionName: 'Resolve conflict in PR #826',
      };
      const pending = (await read()).items;
      expect(pending[0]).toMatchObject({
        id: 'handoff-approval',
        approvalId: 'approval',
        ...names,
      });
      expect(pending[0]).not.toHaveProperty('requestedSessionId');
      expect(pending[1]).toMatchObject({ approvalId: 'other-approval', project: null });
      expect(pending[1]).not.toHaveProperty('sessionName');

      const projectRows = await ctx.store.listProjects();
      const listProjects = vi
        .spyOn(ctx.store, 'listProjects')
        .mockResolvedValue(
          projectRows.map((project) =>
            project.id === 'outside'
              ? { ...project, repo: 'site', forgeConnectionId: 'second-forge' }
              : project,
          ),
        );
      await ctx.store.renameSession('private-release', names.sessionName);
      expect((await read()).items[0]).toMatchObject({ ...names, sessionNameAmbiguous: true });
      listProjects.mockRestore();

      await ctx.store.createSession({
        sessionId: 'other-release',
        worktree: '/other-release',
        model: 'm',
        projectId: 'site',
        name: 'Resolve  conflict in PR #826',
      });
      expect((await read()).items[0]).toMatchObject({ ...names, sessionNameAmbiguous: true });

      await ctx.store.renameSession('release', 'Release <U+202E> plan');
      await ctx.store.renameSession('other-release', 'Release \u202e plan');
      expect((await read()).items[0]).toMatchObject({ sessionNameAmbiguous: true });
      await ctx.store.renameSession('release', '\u200b');
      expect((await read()).items[0]).not.toHaveProperty('sessionName');
      await ctx.store.renameSession('release', 'Release <U+202E> plan');
      await ctx.store.renameSession('other-release', 'Release \u202e pl\u200ban');
      expect((await read()).items[0]).toMatchObject({ sessionNameAmbiguous: true });
      await ctx.store.renameSession('release', 'Caf\u00e9 release');
      await ctx.store.renameSession('other-release', 'Cafe\u0301 release');
      expect((await read()).items[0]).toMatchObject({ sessionNameAmbiguous: true });
      await ctx.store.renameSession('release', names.sessionName);

      emit({
        t: 'tool_result',
        id: 'call',
        output: '{"sessionId":"release","queued":true}',
        isError: false,
      });
      emit({ t: 'text', delta: 'I handed the work over.' });
      setFacts(idle);
      expect((await read()).items).toEqual([
        expect.objectContaining({ id: 'handoff-approval', state: 'sent', queued: true, ...names }),
      ]);

      // A legacy delivery may have only the result's session ID.
      emit(handoff('legacy', 'Old handoff'));
      emit({ t: 'tool_result', id: 'legacy', output: '{"sessionId":"release"}', isError: false });
      expect((await read()).items.at(-1)).toMatchObject({ state: 'sent', ...names });
    } finally {
      await app.close();
    }
  });

  it('serves the recorded result on the card, and nothing for a failed handoff', async () => {
    await enable();
    await ctx.store.upsertProject({
      id: 'site',
      owner: 'team',
      repo: 'site',
      containerName: 'site',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 't1',
      worktree: '/t1',
      model: 'm',
      projectId: 'site',
    });
    await ctx.store.assistant.recordHandoff({
      targetSessionId: 't1',
      assistantSessionId: 'assistant',
      projectId: 'site',
      userId: 'u1',
      title: 'Backup check',
      handedOffAt: new Date(1_000),
    });
    await ctx.store.assistant.claimResult({
      assistantSessionId: 'assistant',
      targetSessionId: 't1',
      handedOffAt: new Date(1_000),
      seq: 9,
      delivered: false,
      summary: 'Waiting for the deployment.',
      blocker: 'Needs your approval.',
      at: new Date(2_000),
    });
    const { app, emit } = server();
    try {
      emit(handoff('h1', 'Backup check'));
      emit({ t: 'tool_result', id: 'h1', output: '{"sessionId":"t1"}', isError: false });
      emit(handoff('h2', 'Refused'));
      emit({ t: 'tool_result', id: 'h2', output: 'refused "sessionId":"t1"', isError: true });
      const read = assistantConversationSchema.parse(
        (await app.inject({ url: '/assistant/conversation' })).json(),
      );
      expect(read.items).toEqual([
        expect.objectContaining({
          title: 'Backup check',
          result: {
            delivered: false,
            summary: 'Waiting for the deployment.',
            blocker: 'Needs your approval.',
            at: 2_000,
          },
        }),
        expect.objectContaining({ title: 'Refused', state: 'failed' }),
      ]);
      expect(read.items[1]).not.toHaveProperty('result');
    } finally {
      await app.close();
    }
  });
});

describe('assistant handoff approvals in the conversation', () => {
  const handoff = (title: string, briefing = 'Check #2965.'): Record<string, unknown> => ({
    target: { newSession: { project: 'heey-global/verity' } },
    title,
    briefing,
  });
  const waiting = (input: Record<string, unknown>): AgentEvent[] => [
    { t: 'prompt', text: 'kein breaking change', initiatedBy: { userId: 'u1' } },
    { t: 'tool_call', id: 'call-1', name: 'mcp__verity__verity_session_handoff', input },
    // The gateway mints its own approval id; the tool call's id never names it.
    { t: 'permission', id: 'gw-1', tool: 'verity_session_handoff', input, riskClass: 'ask' },
  ];
  const pendingOn = (id: string): AssistantSessionFacts => ({
    ...idle,
    approvals: [{ toolUseId: id, tool: 'verity_session_handoff' }],
  });

  it('carries the request and puts the approval on its handoff card', () => {
    const input = handoff(' #2965 must not be breaking ');
    const projection = projectAssistantConversation(sequenced(waiting(input)), pendingOn('gw-1'));
    // The panel decides from this input; without it the card could only send the user away.
    expect(projection.approvals).toEqual([{ id: 'gw-1', tool: 'verity_session_handoff', input }]);
    expect(projection.items.at(-1)).toMatchObject({
      kind: 'assignment',
      state: 'pending',
      approvalId: 'gw-1',
    });
  });

  it('leaves a decided or unrelated approval off the card', () => {
    const events = sequenced(waiting(handoff('One title')));
    // Decided: the summary no longer reports it, so the card must not offer it again.
    expect(projectAssistantConversation(events, idle).items.at(-1)).not.toHaveProperty(
      'approvalId',
    );
    const other = sequenced([
      ...waiting(handoff('One title')),
      {
        t: 'permission',
        id: 'gw-2',
        tool: 'verity_session_handoff',
        input: handoff('Another title'),
        riskClass: 'ask',
      },
    ]);
    expect(projectAssistantConversation(other, pendingOn('gw-2')).items.at(-1)).toMatchObject({
      kind: 'assignment',
      title: 'Another title',
      approvalId: 'gw-2',
    });
  });

  it('uses the same assignment when the permission event arrives before its tool call', () => {
    const [prompt, call, permission] = waiting(handoff('Late call'));
    const projection = projectAssistantConversation(
      sequenced([prompt!, permission!, call!]),
      pendingOn('gw-1'),
    );
    expect(projection.items.filter((item) => item.kind === 'assignment')).toEqual([
      expect.objectContaining({ title: 'Late call', approvalId: 'gw-1' }),
    ]);
  });

  it('shows only the authoritative approvals when several calls have empty input', () => {
    const tool = 'verity_session_handoff';
    const projection = projectAssistantConversation(
      sequenced([
        { t: 'tool_call', id: 'a', name: tool, input: {} },
        { t: 'tool_call', id: 'b', name: tool, input: {} },
        { t: 'permission', id: 'p-a', tool, input: handoff('First'), riskClass: 'ask' },
        { t: 'permission', id: 'p-b', tool, input: handoff('Second'), riskClass: 'ask' },
      ]),
      {
        ...idle,
        approvals: [
          { toolUseId: 'p-a', tool },
          { toolUseId: 'p-b', tool },
        ],
      },
    );
    expect(projection.items).toMatchObject([
      { kind: 'assignment', title: 'First', approvalId: 'p-a' },
      { kind: 'assignment', title: 'Second', approvalId: 'p-b' },
    ]);
  });

  it('keeps two waiting handoffs with one title on their own cards', () => {
    const first = handoff('Same', 'first');
    const second = handoff('Same', 'second');
    const events = sequenced([
      { t: 'prompt', text: 'two', initiatedBy: { userId: 'u1' } },
      { t: 'tool_call', id: 'c-1', name: 'verity_session_handoff', input: first },
      { t: 'tool_call', id: 'c-2', name: 'verity_session_handoff', input: second },
      {
        t: 'permission',
        id: 'gw-1',
        tool: 'verity_session_handoff',
        input: first,
        riskClass: 'ask',
      },
      {
        t: 'permission',
        id: 'gw-2',
        tool: 'verity_session_handoff',
        input: second,
        riskClass: 'ask',
      },
    ]);
    const projection = projectAssistantConversation(events, {
      ...idle,
      approvals: [
        { toolUseId: 'gw-1', tool: 'verity_session_handoff' },
        { toolUseId: 'gw-2', tool: 'verity_session_handoff' },
      ],
    });
    expect(
      projection.items.flatMap((item) => (item.kind === 'assignment' ? [item.approvalId] : [])),
    ).toEqual(['gw-1', 'gw-2']);
  });

  it('leaves a card a crashed turn left pending to itself', () => {
    const stale: AgentEvent[] = [
      { t: 'prompt', text: 'earlier', initiatedBy: { userId: 'u1' } },
      { t: 'tool_call', id: 'old', name: 'verity_session_handoff', input: handoff('T') },
      { t: 'error', kind: 'spawn', message: 'turn crashed' },
    ];
    const projection = projectAssistantConversation(
      sequenced([...stale, ...waiting(handoff('T'))]),
      pendingOn('gw-1'),
    );
    expect(
      projection.items.flatMap((item) => (item.kind === 'assignment' ? [item.approvalId] : [])),
    ).toEqual([undefined, 'gw-1']);
  });

  it('drops a request too large to carry, for an on-demand read', () => {
    const input = handoff('Long', 'x'.repeat(100 * 1_024));
    const projection = projectAssistantConversation(sequenced(waiting(input)), pendingOn('gw-1'));
    expect(projection.approvals).toEqual([{ id: 'gw-1', tool: 'verity_session_handoff' }]);
    // Still its card's approval: one card that can fetch it by the approval id.
    expect(projection.items.at(-1)).toMatchObject({ approvalId: 'gw-1' });
  });

  it('holds all approval inputs to one budget, so several cannot multiply the read', () => {
    const big = handoff('Big', 'x'.repeat(60 * 1_024));
    const second = handoff('Second', 'y'.repeat(60 * 1_024));
    const events = sequenced([
      ...waiting(big),
      {
        t: 'permission',
        id: 'gw-2',
        tool: 'verity_session_handoff',
        input: second,
        riskClass: 'ask',
      },
    ]);
    const projection = projectAssistantConversation(events, {
      ...idle,
      approvals: [
        { toolUseId: 'gw-1', tool: 'verity_session_handoff' },
        { toolUseId: 'gw-2', tool: 'verity_session_handoff' },
      ],
    });
    expect(projection.approvals.map((approval) => 'input' in approval)).toEqual([true, false]);
  });

  it('serves a handoff from the budget before a larger approval asked earlier', () => {
    const mail = { to: 'a@b.c', body: 'm'.repeat(90 * 1_024) };
    const events = sequenced([
      { t: 'permission', id: 'mail', tool: 'verity_gmail', input: mail, riskClass: 'ask' },
      ...waiting(handoff('T', 'b'.repeat(20 * 1_024))),
    ]);
    const projection = projectAssistantConversation(events, {
      ...idle,
      approvals: [
        { toolUseId: 'mail', tool: 'verity_gmail' },
        { toolUseId: 'gw-1', tool: 'verity_session_handoff' },
      ],
    });
    expect(projection.approvals.map((approval) => [approval.id, 'input' in approval])).toEqual([
      ['mail', false],
      ['gw-1', true],
    ]);
  });

  it('keeps a later independent reply after omitting the handoff confirmation', () => {
    const projection = projectAssistantConversation(
      sequenced([
        ...waiting(handoff('T')),
        { t: 'tool_result', id: 'call-1', isError: false, output: { sessionId: 'target' } },
        { t: 'text', delta: 'Handed over.' },
        { t: 'tool_call', id: 'lookup', name: 'verity_assistant', input: { action: 'projects' } },
        { t: 'tool_result', id: 'lookup', isError: false, output: {} },
        { t: 'text', delta: 'The other project is available.' },
      ]),
      idle,
    );
    expect(projection.items.filter((item) => item.kind === 'reply')).toEqual([
      expect.objectContaining({ text: 'The other project is available.' }),
    ]);
  });

  it('keeps a substantive answer when the handoff is the last action', () => {
    const projection = projectAssistantConversation(
      sequenced([
        ...waiting(handoff('T')),
        { t: 'tool_result', id: 'call-1', isError: false, output: { sessionId: 'target' } },
        { t: 'text', delta: 'Handed over.' },
        { t: 'text', delta: ' The release branch has two required checks.' },
      ]),
      idle,
    );
    expect(projection.items.filter((item) => item.kind === 'reply')).toEqual([
      expect.objectContaining({ text: 'Handed over. The release branch has two required checks.' }),
    ]);
  });

  it('tells a handoff declined on its card from one that failed', () => {
    const result = (text: string): AgentEvent => ({
      t: 'tool_result',
      id: 'call-1',
      isError: true,
      output: [{ type: 'text', text }],
    });
    const declined = projectAssistantConversation(
      sequenced([...waiting(handoff('T')), result(ASSISTANT_HANDOFF_DECLINED)]),
      idle,
    );
    expect(declined.items.at(-1)).toMatchObject({ state: 'failed', declined: true });
    const failed = projectAssistantConversation(
      sequenced([...waiting(handoff('T')), result('Project access changed.')]),
      idle,
    );
    expect(failed.items.at(-1)).toMatchObject({ state: 'failed' });
    expect(failed.items.at(-1)).not.toHaveProperty('declined');
  });
});

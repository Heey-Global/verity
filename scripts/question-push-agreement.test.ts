import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '../packages/events/src/index.js';
import { sessionSummarySchema } from '../packages/mobile/src/api.js';
import { inboxView } from '../packages/mobile/src/ui/inbox.js';
import { projectAgentMark } from '../packages/mobile/src/ui/projectCardState.js';
import { sessionAgentWorking } from '../packages/mobile/src/ui/sessionWork.js';
import { createSessionChangeFeed } from '../packages/server/src/live/live-hub.js';
import type { PushSender } from '../packages/server/src/push-sender.js';
import { buildServer } from '../packages/server/src/server.js';
import { InMemoryEventBus, SessionWriter, type Conductor } from '../packages/session/src/index.js';
import { createIsolatedTestDb, truncateAll, type TestDb } from '../packages/store/src/testing.js';

/**
 * "Reply needed" and Home's question card must name the same sessions. Each is
 * plausible on its own, so a rule changed on one side leaves every other test
 * green while people are called to questions no view shows. Here one turn runs
 * through the real writer, bus, store, server and the app's inbox, and both
 * sides have to agree.
 */
const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 };
const opened: AgentEvent[] = [
  { t: 'session', id: 's1', worktree: '/wt/s1', model: 'm' },
  { t: 'prompt', text: 'go' },
];
const text = (delta: string): AgentEvent => ({ t: 'text', delta });
const choices: AgentEvent = { t: 'choices', options: [{ label: 'Yes' }, { label: 'No' }] };
const ended: AgentEvent[] = [
  { t: 'result', usage, stopReason: 'end_turn' },
  { t: 'status', state: 'completed' },
];

const fakeConductor = (used: Partial<Conductor>): Conductor => used as Conductor;

describe('question push and Home card', () => {
  let ctx: TestDb;
  let app: FastifyInstance;
  let bus: InMemoryEventBus;
  let busy: boolean;
  let queued: number;
  const changes = createSessionChangeFeed();
  const send = vi.fn<PushSender['send']>();

  beforeAll(async () => {
    ctx = await createIsolatedTestDb();
  });
  afterAll(async () => {
    await ctx.close();
  });
  const start = (): void => {
    bus = new InMemoryEventBus();
    app = buildServer({
      eventStore: ctx.store,
      bus,
      sessionChanges: changes,
      conductor: fakeConductor({
        isBusy: () => busy,
        queuedCount: () => queued,
        queuedItems: () => [],
        pendingPermissions: () => [],
      }),
      pushEnabled: true,
      pushSender: {
        send,
        processDueReceipts: vi.fn(),
        start: vi.fn(),
        close: vi.fn().mockResolvedValue(undefined),
      },
      pushFirePointDebounceMs: 0,
    });
  };
  beforeEach(async () => {
    await truncateAll(ctx.db);
    send.mockReset().mockResolvedValue({
      targets: 1,
      ticketsAccepted: 1,
      ticketErrors: 0,
      receiptsQueued: 1,
      pruned: 0,
      transportErrors: 0,
    });
    busy = false;
    queued = 0;
    // A session outside any project notifies its administrators.
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    vi.spyOn(ctx.store, 'listActiveAdministratorIds').mockResolvedValue(['admin']);
    vi.spyOn(ctx.store, 'listDevicePushTokensForUsers').mockResolvedValue([
      {
        authTokenId: 'phone',
        userId: 'admin',
        expoToken: 'ExpoPushToken[phone]',
        platform: 'ios',
        createdAt: 0,
        updatedAt: 0,
      },
    ]);
    start();
  });
  afterEach(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  const write = async (events: readonly AgentEvent[]): Promise<void> => {
    const writer = new SessionWriter(ctx.store, { bus }, 's1');
    for (const event of events) await writer.write(event);
  };
  const release = (): void => {
    busy = false;
    changes.emit('s1', 'activity');
  };
  /** Long enough for a push due now to have been sent. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
  const pushes = (): string[] => send.mock.calls.map(([sent]) => String(sent.data['kind']));
  const cards = async (): Promise<string[]> => {
    const listed = (await app.inject({ method: 'GET', url: '/sessions' })).json<unknown[]>();
    const sessions = listed.map((session) => sessionSummarySchema.parse(session));
    return inboxView({ sessions, projects: [], now: 0 }).visible.map((item) => item.kind);
  };

  it.each<[string, AgentEvent[], boolean]>([
    ['prose question', [text('Shall I merge it?')], true],
    ['offered choices', [text('Pick one.'), choices], true],
    ['ordinary completion', [text('Merged.')], false],
    ['question answered by the agent itself', [text('Why? Because.')], false],
  ])('agree on a turn ending with: %s', async (_name, said, asks) => {
    await write([...opened, ...said, ...ended]);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(pushes()).toEqual([asks ? 'question' : 'completed']);
    expect(await cards()).toEqual(asks ? ['question'] : []);
  });

  it.each([
    ['prose', [text('Shall I merge it?')]],
    ['choices', [choices]],
  ])('both wait until the turn has released the session (%s)', async (_name, said) => {
    busy = true;
    await write([...opened, ...said, ...ended]);
    await settle();
    expect(pushes()).toEqual([]);
    expect(await cards()).toEqual([]);

    release();
    await vi.waitFor(() => expect(pushes()).toEqual(['question']));
    expect(await cards()).toEqual(['question']);
  });

  it('neither asks when a queued message goes on by itself', async () => {
    busy = true;
    queued = 1;
    await write([...opened, text('Shall I merge it?'), ...ended]);
    release();
    await settle();
    expect(pushes()).toEqual([]);
    expect(await cards()).toEqual([]);

    queued = 0;
    await write([...opened, text('Merged.'), ...ended]);
    await vi.waitFor(() => expect(pushes()).toEqual(['completed']));
    expect(await cards()).toEqual([]);
  });

  it('keeps the card over a restart without a second push', async () => {
    await write([...opened, text('Shall I merge it?'), ...ended]);
    await vi.waitFor(() => expect(pushes()).toEqual(['question']));
    await app.close();
    start();
    changes.emit('s1', 'activity');
    await settle();
    expect(pushes()).toEqual(['question']);
    expect(await cards()).toEqual(['question']);
  });

  it('recognises a question whose turn began before a restart', async () => {
    await write([...opened, choices]);
    await app.close();
    start();
    await write([opened[0]!, ...ended]);
    await vi.waitFor(() => expect(pushes()).toEqual(['question']));
    expect(await cards()).toEqual(['question']);
  });

  it('marks the waiting session as asking, not as working', async () => {
    await write([...opened, text('Shall I merge it?'), ...ended]);
    const listed = (await app.inject({ method: 'GET', url: '/sessions' })).json<unknown[]>();
    const sessions = listed.map((session) => sessionSummarySchema.parse(session));
    expect(sessions.map(sessionAgentWorking)).toEqual([false]);
    expect(projectAgentMark({ sessions, unread: new Set(), waiting: false })).toBe('question');
    // The detail seeds the Stop button; a question must not leave it showing.
    const detail = (await app.inject({ method: 'GET', url: '/sessions/s1' })).json();
    expect(detail).toMatchObject({ status: 'awaiting_input', busy: false });
  });

  it('numbers questions, so push and card name the same one and a later one differs', async () => {
    const asked: unknown[] = [];
    for (const round of [1, 2]) {
      await write([...opened, text('Shall I merge it?'), ...ended]);
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(round));
      const [listed] = (await app.inject({ method: 'GET', url: '/sessions' })).json<
        { openQuestionSeq: number }[]
      >();
      expect(send.mock.calls[round - 1]?.[0].data['questionSeq']).toBe(listed?.openQuestionSeq);
      const detail = (await app.inject({ method: 'GET', url: '/sessions/s1' })).json<{
        status: string;
      }>();
      expect(detail.status).toBe('awaiting_input');
      asked.push(listed?.openQuestionSeq);
    }
    expect(asked[0]).not.toBe(asked[1]);
  });
});

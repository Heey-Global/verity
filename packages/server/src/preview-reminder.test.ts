import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPreviewReminder, type PreviewReminderDeps } from './preview-reminder.js';

const turns = vi.fn(async () => [] as { sessionId: string; promptSeq: number }[]);
const events = vi.fn(async () => [{ event: { t: 'result' } }] as unknown[]);
const previews = vi.fn(async () => [] as { serverId: string | null }[]);
const servers = vi.fn(async () => [] as object[]);
const dispatch = vi.fn<PreviewReminderDeps['dispatch']>(async () => undefined);
let reminded: Set<string>;
let planning: string | undefined;
let reminder: ReturnType<typeof createPreviewReminder>;

const website = { port: 41_000, name: 'vite', scope: 'session', managedInstanceId: 'i1' };

beforeEach(() => {
  vi.resetAllMocks();
  events.mockResolvedValue([{ event: { t: 'result' } }]);
  previews.mockResolvedValue([]);
  servers.mockResolvedValue([website]);
  reminded = new Set();
  planning = undefined;
  reminder = createPreviewReminder({
    store: {
      getSession: async () => ({ planning }),
      listRunningTurns: turns,
      getEventsAfter: events,
      promptInitiatorAt: async () => ({ userId: 'u1' }),
      managedDevServers: {
        getInstance: async () => ({ serverId: 'server-1' }),
        get: async () => ({ name: 'Shop' }),
      },
      sessionPreviews: {
        list: previews,
        claimReminder: async (_session: string, key: string) =>
          !reminded.has(key) && Boolean(reminded.add(key)),
        releaseReminder: async (_session: string, key: string) => void reminded.delete(key),
      },
    } as never,
    listServers: servers as never,
    dispatch,
  });
});

const turn = async () => {
  turns.mockResolvedValue([{ sessionId: 's1', promptSeq: 7 }]);
  await reminder.tick();
  expect(dispatch.mock.calls.length).toBeLessThanOrEqual(1);
  turns.mockResolvedValue([]);
  await reminder.tick();
};

describe('reminding an agent of a server without a preview', () => {
  it('reminds once, in the name of the person whose turn ended', async () => {
    await turn();
    await turn();
    expect(dispatch).toHaveBeenCalledOnce();
    const [sessionId, prompt, options] = dispatch.mock.calls[0]!;
    expect(sessionId).toBe('s1');
    expect(prompt).toContain('"Shop" still runs');
    expect(prompt).not.toContain('41000');
    expect(options.initiatedBy).toEqual({ userId: 'u1' });
  });

  it('stays quiet for shown servers, helpers and other sessions', async () => {
    previews.mockResolvedValue([{ serverId: 'server-1' }]);
    servers.mockResolvedValue([website, { port: 3000, name: 'x', scope: 'project' }]);
    await turn();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    ['a cancelled turn', [{ t: 'result' }, { t: 'interrupted' }]],
    ['a failed turn', [{ t: 'error' }]],
    ['a question to the user', [{ t: 'choices' }, { t: 'result' }]],
  ])('waits after %s and reminds at the next end', async (_case, log) => {
    events.mockResolvedValueOnce(log.map((event) => ({ event })));
    await turn();
    expect(dispatch).not.toHaveBeenCalled();
    await turn();
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it('does not interrupt planning', async () => {
    planning = 'active';
    await turn();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('tries again when the user sent a message first', async () => {
    dispatch.mockRejectedValueOnce(new Error('session is busy'));
    await turn();
    expect(reminded.size).toBe(0);
    dispatch.mockClear();
    await turn();
    expect(dispatch).toHaveBeenCalledOnce();
  });
});

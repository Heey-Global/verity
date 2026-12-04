import { expect, it, vi } from 'vitest';
import { VerityApiError, type VerityClient } from '../api.js';
import { FakeTransport } from '../live/testing.js';
import { SessionModel } from './session.js';
import { DETAIL_RETRY_MS } from './sessionDetailNormalize.js';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// The session screen locks Send, Allow and file changes from this field; were the
// model to drop it, a reader would be offered every action again, with nothing
// failing until the server refuses the press.
it('hands the viewer’s rights from session detail to the screen', async () => {
  const viewer = {
    canExecute: false,
    canCode: false,
    canManage: false,
    isAdministrator: false,
    canDelete: false,
  };
  const api = {
    getSession: vi.fn().mockResolvedValue({ resumable: true, status: 'idle', viewer }),
    getActivity: vi.fn().mockResolvedValue({ busy: false, queued: [] }),
    getBoundedHistory: vi.fn().mockResolvedValue({
      contract: 'bounded-history-v1',
      kind: 'page',
      snapshotSeq: 0,
      beforeSeq: 0,
      events: [],
      hasMore: false,
    }),
  };
  const model = new SessionModel({
    client: api as unknown as VerityClient,
    sessionId: 's1',
    transport: new FakeTransport(),
  });
  try {
    model.start();
    await flush();
    expect(model.state.viewer).toEqual(viewer);
  } finally {
    model.stop();
  }
});

// The screen offers nothing until it has read the person's rights, so one
// failed detail read must not leave an administrator locked out until the
// connection drops and recovers.
it('reads the session detail again after it failed, until it answers', async () => {
  vi.useFakeTimers();
  const viewer = {
    canExecute: true,
    canCode: true,
    canManage: true,
    isAdministrator: true,
    canDelete: true,
  };
  const getSession = vi
    .fn()
    .mockRejectedValueOnce(new Error('503'))
    .mockRejectedValueOnce(new Error('503'))
    .mockResolvedValue({ resumable: true, status: 'idle', viewer });
  const model = new SessionModel({
    client: {
      getSession,
      getActivity: vi.fn().mockResolvedValue({ busy: false, queued: [] }),
      getBoundedHistory: vi.fn().mockReturnValue(new Promise(() => undefined)),
    } as unknown as VerityClient,
    sessionId: 's1',
    transport: new FakeTransport(),
    activityPollMs: 0,
  });
  try {
    model.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(model.state.detailLoaded).toBe(false);
    await vi.advanceTimersByTimeAsync(DETAIL_RETRY_MS);
    expect(getSession).toHaveBeenCalledTimes(2);
    // The wait doubles, so a server that is down is not asked every two seconds.
    await vi.advanceTimersByTimeAsync(DETAIL_RETRY_MS);
    expect(getSession).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(DETAIL_RETRY_MS);
    expect(getSession).toHaveBeenCalledTimes(3);
    expect(model.state.detailLoaded).toBe(true);
    expect(model.state.viewer).toEqual(viewer);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(getSession).toHaveBeenCalledTimes(3);
  } finally {
    model.stop();
    vi.useRealTimers();
  }
});

it('stops reading the detail again once the screen has left', async () => {
  vi.useFakeTimers();
  const getSession = vi.fn().mockRejectedValue(new Error('503'));
  const model = new SessionModel({
    client: {
      getSession,
      getActivity: vi.fn().mockResolvedValue({ busy: false, queued: [] }),
      getBoundedHistory: vi.fn().mockReturnValue(new Promise(() => undefined)),
    } as unknown as VerityClient,
    sessionId: 's1',
    transport: new FakeTransport(),
    activityPollMs: 0,
  });
  try {
    model.start();
    await vi.advanceTimersByTimeAsync(0);
    model.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(getSession).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

// A deleted or forbidden session answers the same every time, so asking again
// only adds load.
it('settles on what the server did before once it refused the detail', async () => {
  vi.useFakeTimers();
  const getSession = vi.fn().mockRejectedValue(new VerityApiError(403, 'forbidden'));
  const model = new SessionModel({
    client: {
      getSession,
      getActivity: vi.fn().mockResolvedValue({ busy: false, queued: [] }),
      getBoundedHistory: vi.fn().mockReturnValue(new Promise(() => undefined)),
    } as unknown as VerityClient,
    sessionId: 's1',
    transport: new FakeTransport(),
    activityPollMs: 0,
  });
  try {
    model.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(getSession).toHaveBeenCalledTimes(1);
    // Otherwise the screen would wait for rights that never come and lock
    // everything, the send whose 410 marks a vanished session included.
    expect(model.state.detailLoaded).toBe(true);
    expect(model.state.viewer).toBeUndefined();
  } finally {
    model.stop();
    vi.useRealTimers();
  }
});

// Picking another account for the model already running must still reach the
// server: were `switchModel` to treat the same model as a no-op, the picker
// would close and the person's turns would stay on the account at its limit.
it('switches only the account when the model stays, and shows the chosen one', async () => {
  const setSessionModel = vi
    .fn()
    .mockResolvedValue({ sessionId: 's1', model: 'claude-opus-5-5', deferred: false });
  const getSession = vi
    .fn()
    .mockResolvedValueOnce({ resumable: true, status: 'idle', model: 'claude-opus-5-5' })
    .mockResolvedValue({
      resumable: true,
      status: 'idle',
      model: 'claude-opus-5-5',
      account: 'pro',
    });
  const model = new SessionModel({
    client: {
      getSession,
      setSessionModel,
      getActivity: vi.fn().mockResolvedValue({ busy: false, queued: [] }),
      getBoundedHistory: vi.fn().mockReturnValue(new Promise(() => undefined)),
    } as unknown as VerityClient,
    sessionId: 's1',
    transport: new FakeTransport(),
    activityPollMs: 0,
  });
  try {
    model.start();
    await flush();
    expect(model.state.account).toBeUndefined();
    await model.switchModel('claude-opus-5-5');
    expect(setSessionModel).not.toHaveBeenCalled();
    await model.switchModel('claude-opus-5-5', 'pro');
    expect(setSessionModel).toHaveBeenCalledWith('s1', 'claude-opus-5-5', 'pro');
    // At once, not only after the detail is read again: the picker marks it from here.
    expect(model.state.account).toBe('pro');
  } finally {
    model.stop();
  }
});

// Session readings carry no account. Were the detail read after an account switch
// to bring back the old account's "limit reached", the banner would stay up for
// an account with room and offer the very account that was just refused.
it('leaves the abandoned account’s limit behind when switching accounts', async () => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const blocked = { status: 'rejected', resetsAt, window: 'five_hour', providerLabel: 'Claude' };
  let chosen = 'max';
  const getSession = vi.fn().mockImplementation(async () => ({
    resumable: true,
    status: 'idle',
    model: 'claude-opus-5-5',
    account: chosen,
    rateLimits: [blocked],
  }));
  const model = new SessionModel({
    client: {
      getSession,
      setSessionModel: vi.fn().mockImplementation(async (_id, _model, account: string) => {
        chosen = account;
        return { sessionId: 's1', model: 'claude-opus-5-5', deferred: false };
      }),
      getActivity: vi.fn().mockResolvedValue({ busy: false, queued: [] }),
      getBoundedHistory: vi.fn().mockReturnValue(new Promise(() => undefined)),
    } as unknown as VerityClient,
    sessionId: 's1',
    transport: new FakeTransport(),
    activityPollMs: 0,
  });
  const reread = async (times: number) => {
    await vi.waitFor(() => expect(getSession).toHaveBeenCalledTimes(times));
    await flush();
  };
  try {
    model.start();
    await vi.waitFor(() => expect(model.state.session.rateLimit?.status).toBe('rejected'));
    await model.switchModel('claude-opus-5-5', 'pro');
    await reread(2);
    expect(model.state.account).toBe('pro');
    expect(model.state.session.rateLimit).toBeUndefined();
    // A second switch shows nothing to leave behind, and must not forget the first.
    await model.switchModel('claude-opus-5-5', 'team');
    await reread(3);
    expect(model.state.session.rateLimit).toBeUndefined();
    // Back on the account at its limit, its reading counts again.
    await model.switchModel('claude-opus-5-5', 'max');
    await vi.waitFor(() => expect(model.state.session.rateLimit?.status).toBe('rejected'));
  } finally {
    model.stop();
  }
});

// The default account reads as no account until it is picked by id; were the
// session to file its reading under "no account", picking it back by id would
// leave its real limit hidden until a send is refused.
it('counts the default account’s limit again when it is picked back by id', async () => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const blocked = { status: 'rejected', resetsAt, window: 'five_hour', providerLabel: 'Claude' };
  const model = new SessionModel({
    client: {
      getSession: vi.fn().mockResolvedValue({
        resumable: true,
        status: 'idle',
        model: 'claude-opus-5-5',
        rateLimits: [blocked],
      }),
      setSessionModel: vi
        .fn()
        .mockResolvedValue({ sessionId: 's1', model: 'claude-opus-5-5', deferred: false }),
      getActivity: vi.fn().mockResolvedValue({ busy: false, queued: [] }),
      getBoundedHistory: vi.fn().mockReturnValue(new Promise(() => undefined)),
    } as unknown as VerityClient,
    sessionId: 's1',
    transport: new FakeTransport(),
    activityPollMs: 0,
  });
  try {
    model.start();
    await vi.waitFor(() => expect(model.state.session.rateLimit?.status).toBe('rejected'));
    await model.switchModel('claude-opus-5-5', 'pro', 'max');
    await vi.waitFor(() => expect(model.state.session.rateLimit).toBeUndefined());
    await model.switchModel('claude-opus-5-5', 'max', 'pro');
    await vi.waitFor(() => expect(model.state.session.rateLimit?.status).toBe('rejected'));
  } finally {
    model.stop();
  }
});

// Following the default again must reach the server as `account: null`; were it
// dropped as "no account given", the session would stay pinned to the old one.
it('returns to the default account with an explicit null', async () => {
  let chosen: string | undefined = 'pro';
  const setSessionModel = vi.fn().mockImplementation(async (_id, _model, account) => {
    chosen = account ?? undefined;
    return { sessionId: 's1', model: 'claude-opus-5-5', deferred: false };
  });
  const model = new SessionModel({
    client: {
      getSession: vi.fn().mockImplementation(async () => ({
        resumable: true,
        status: 'idle',
        model: 'claude-opus-5-5',
        ...(chosen === undefined ? {} : { account: chosen }),
      })),
      setSessionModel,
      getActivity: vi.fn().mockResolvedValue({ busy: false, queued: [] }),
      getBoundedHistory: vi.fn().mockReturnValue(new Promise(() => undefined)),
    } as unknown as VerityClient,
    sessionId: 's1',
    transport: new FakeTransport(),
    activityPollMs: 0,
  });
  try {
    model.start();
    await vi.waitFor(() => expect(model.state.account).toBe('pro'));
    await model.switchModel('claude-opus-5-5', null, 'pro');
    expect(setSessionModel).toHaveBeenCalledWith('s1', 'claude-opus-5-5', null);
    expect(model.state.account).toBeUndefined();
    // Already on the default: nothing to send.
    await model.switchModel('claude-opus-5-5', null, null);
    expect(setSessionModel).toHaveBeenCalledTimes(1);
  } finally {
    model.stop();
  }
});

// The default is filed as "no account" when left and comes back as `null`; the
// two must meet, or the default's real limit stays hidden after a round trip.
it('counts the default account’s limit again after a round trip through null', async () => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const blocked = { status: 'rejected', resetsAt, window: 'five_hour', providerLabel: 'Claude' };
  let chosen: string | undefined;
  const model = new SessionModel({
    client: {
      getSession: vi.fn().mockImplementation(async () => ({
        resumable: true,
        status: 'idle',
        model: 'claude-opus-5-5',
        rateLimits: [blocked],
        ...(chosen === undefined ? {} : { account: chosen }),
      })),
      setSessionModel: vi.fn().mockImplementation(async (_id, _model, account) => {
        chosen = account ?? undefined;
        return { sessionId: 's1', model: 'claude-opus-5-5', deferred: false };
      }),
      getActivity: vi.fn().mockResolvedValue({ busy: false, queued: [] }),
      getBoundedHistory: vi.fn().mockReturnValue(new Promise(() => undefined)),
    } as unknown as VerityClient,
    sessionId: 's1',
    transport: new FakeTransport(),
    activityPollMs: 0,
  });
  try {
    model.start();
    await vi.waitFor(() => expect(model.state.session.rateLimit?.status).toBe('rejected'));
    await model.switchModel('claude-opus-5-5', 'pro', null);
    await vi.waitFor(() => expect(model.state.session.rateLimit).toBeUndefined());
    await model.switchModel('claude-opus-5-5', null, 'pro');
    await vi.waitFor(() => expect(model.state.session.rateLimit?.status).toBe('rejected'));
  } finally {
    model.stop();
  }
});

// A session pinned to the default by id that picks the default stays on the same
// account: the pin must be cleared, but the account's real limit must not be
// filed away as one it left, or the banner would vanish before a refused turn.
it('clears a pin on the default without hiding its limit', async () => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const blocked = { status: 'rejected', resetsAt, window: 'five_hour', providerLabel: 'Claude' };
  let chosen: string | undefined = 'max';
  const setSessionModel = vi.fn().mockImplementation(async (_id, _model, account) => {
    chosen = account ?? undefined;
    return { sessionId: 's1', model: 'claude-opus-5-5', deferred: false };
  });
  const getSession = vi.fn().mockImplementation(async () => ({
    resumable: true,
    status: 'idle',
    model: 'claude-opus-5-5',
    rateLimits: [blocked],
    ...(chosen === undefined ? {} : { account: chosen }),
  }));
  const model = new SessionModel({
    client: {
      getSession,
      setSessionModel,
      getActivity: vi.fn().mockResolvedValue({ busy: false, queued: [] }),
      getBoundedHistory: vi.fn().mockReturnValue(new Promise(() => undefined)),
    } as unknown as VerityClient,
    sessionId: 's1',
    transport: new FakeTransport(),
    activityPollMs: 0,
  });
  try {
    model.start();
    await vi.waitFor(() => expect(model.state.account).toBe('max'));
    await model.switchModel('claude-opus-5-5', null, null);
    expect(setSessionModel).toHaveBeenCalledWith('s1', 'claude-opus-5-5', null);
    await vi.waitFor(() => expect(getSession).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(model.state.session.rateLimit?.status).toBe('rejected'));
    expect(model.state.account).toBeUndefined();
  } finally {
    model.stop();
  }
});

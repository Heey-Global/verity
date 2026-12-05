import type { DomainEvent, LiveTopicSink, ProjectRecord } from '@verity/mobile';
import { act, render, renderHook } from '@testing-library/react-native';
import { createElement } from 'react';
import {
  onOverviewFollowsChanged,
  overviewFollows,
  useOverviewStore,
  useOverviewTopics,
} from './overviewTopics';

const mockSinks = new Map<string, LiveTopicSink>();
const mockUnsubscribed: string[] = [];
const mockSubscribed: string[] = [];
jest.mock('./liveConnection', () => ({
  liveConnectionFor: () => ({
    subscribeTopic: (topic: string, sink: LiveTopicSink) => {
      mockSinks.set(topic, sink);
      mockSubscribed.push(topic);
      return () => mockUnsubscribed.push(topic);
    },
  }),
}));
// Each test signs in to its own account, so it starts from an empty store.
let mockAccount = 0;
const mockAccountListeners = new Set<() => void>();
jest.mock('./authToken', () => ({
  subscribeAuthToken: (listener: () => void) => {
    mockAccountListeners.add(listener);
    return () => mockAccountListeners.delete(listener);
  },
}));
jest.mock('./browserSession', () => ({ subscribeBrowserSession: () => () => undefined }));
jest.mock('./tasksStore', () => ({ taskAccountScope: () => `account-${mockAccount}` }));

const answered = (rev: number): DomainEvent => ({ t: 'choices.answered', sessionId: 's1', rev });

beforeEach(() => {
  mockAccount += 1;
  mockSinks.clear();
  mockSubscribed.length = 0;
  mockUnsubscribed.length = 0;
});

describe('useOverviewTopics', () => {
  it('subscribes each project once and resubscribes only when the set changes', async () => {
    const { rerender, unmount } = await renderHook(
      ({ ids }: { ids: string[] }) =>
        useOverviewTopics(
          'https://core.example',
          ids,
          () => undefined,
          () => undefined,
        ),
      { initialProps: { ids: ['p2', 'p1', 'p1'] } },
    );
    expect([...mockSinks.keys()].sort()).toEqual(['project:p1', 'project:p2']);
    await rerender({ ids: ['p1', 'p2'] });
    expect(mockUnsubscribed).toEqual([]);
    await rerender({ ids: ['p1'] });
    expect(mockUnsubscribed.sort()).toEqual(['project:p1', 'project:p2']);
    await unmount();
  });

  it('delivers each revision once and reads once for a burst of resyncs', async () => {
    const events: DomainEvent[] = [];
    const resyncs = jest.fn();
    await renderHook(() =>
      useOverviewTopics('https://core.example', ['p1', 'p2'], (e) => events.push(e), resyncs),
    );
    const sink = mockSinks.get('project:p1')!;
    sink.event(answered(2));
    sink.event(answered(2));
    expect(events).toEqual([answered(2)]);
    // A new subscription is answered with resync by every topic at once.
    mockSinks.get('project:p1')!.resync();
    mockSinks.get('project:p2')!.resync();
    await Promise.resolve();
    expect(resyncs).toHaveBeenCalledTimes(1);
    // The snapshot now decides; an older revision applies again afterwards.
    sink.event(answered(1));
    expect(events).toEqual([answered(2), answered(1)]);
  });

  // Verity Control has no project, so its row and requests reach only its own
  // topic. Without it the session list cannot stop watching `/sessions`, and
  // the server rebuilds the whole list every thirty seconds.
  it('follows listed sessions without a project on their own topic', async () => {
    const events: DomainEvent[] = [];
    const { unmount } = await renderHook(() =>
      useOverviewTopics(
        'https://core.example',
        ['p1'],
        (e) => events.push(e),
        () => undefined,
        ['control'],
      ),
    );
    expect([...mockSinks.keys()].sort()).toEqual(['project:p1', 'session:control']);
    mockSinks.get('session:control')!.event(answered(3));
    expect(events).toEqual([answered(3)]);
    await unmount();
    expect(mockUnsubscribed.sort()).toEqual(['project:p1', 'session:control']);
  });

  // Session topics share the connection's 64 with open sessions; the overview
  // takes a few, and the list keeps watching for any it could not follow.
  it('follows at most eight sessions without a project, leaving project topics their share', async () => {
    const sessions = Array.from({ length: 10 }, (_, index) => `s${index}`);
    await renderHook(() =>
      useOverviewTopics(
        'https://core.example',
        ['p1'],
        () => undefined,
        () => undefined,
        sessions,
      ),
    );
    const subscribed = [...mockSinks.keys()];
    expect(subscribed.filter((topic) => topic.startsWith('session:'))).toHaveLength(8);
    expect(subscribed).toContain('project:p1');
    // The list's coverage asks the hub, not the connection: a topic the hub
    // could not take does not feed the list, whoever else follows it.
    expect(overviewFollows('https://core.example', 'session:s0')).toBe(true);
    expect(overviewFollows('https://core.example', 'session:s9')).toBe(false);
    expect(overviewFollows('https://other.example', 'session:s0')).toBe(false);
  });

  // The connection may keep a session topic for an open session screen while
  // the overview takes or releases it; only this tells the list to re-check.
  it('tells listeners when the overview takes or releases a topic', async () => {
    const changed = jest.fn();
    const stop = onOverviewFollowsChanged(changed);
    const { unmount } = await renderHook(() =>
      useOverviewTopics(
        'https://core.example',
        [],
        () => undefined,
        () => undefined,
        ['control'],
      ),
    );
    expect(changed).toHaveBeenCalledTimes(1);
    await unmount();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(overviewFollows('https://core.example', 'session:control')).toBe(false);
    stop();
  });

  it('shares one subscription and one gate between views of the same project', async () => {
    const home: DomainEvent[] = [];
    const page: DomainEvent[] = [];
    const homeView = await renderHook(() =>
      useOverviewTopics('https://core.example', ['p1', 'p2'], (e) => home.push(e), jest.fn()),
    );
    const pageView = await renderHook(() =>
      useOverviewTopics('https://core.example', ['p1'], (e) => page.push(e), jest.fn()),
    );
    expect(mockSubscribed.sort()).toEqual(['project:p1', 'project:p2']);
    mockSinks.get('project:p1')!.event(answered(3));
    mockSinks.get('project:p2')!.event({ t: 'choices.answered', sessionId: 's2', rev: 1 });
    expect(home).toHaveLength(2);
    // The page hears its own project only.
    expect(page).toEqual([answered(3)]);
    // Leaving the page keeps the topic Home still shows.
    await pageView.unmount();
    expect(mockUnsubscribed).toEqual([]);
    await homeView.unmount();
    expect(mockUnsubscribed.sort()).toEqual(['project:p1', 'project:p2']);
  });

  it('asks a view joining a live topic to read, since the server answers only new subscriptions', async () => {
    await renderHook(() => useOverviewTopics('https://core.example', ['p1'], jest.fn(), jest.fn()));
    const joined = jest.fn();
    await renderHook(() => useOverviewTopics('https://core.example', ['p1'], jest.fn(), joined));
    await Promise.resolve();
    expect(joined).toHaveBeenCalledTimes(1);
    expect(mockSubscribed).toEqual(['project:p1']);
  });

  it('keeps topics for a project page while Home waits past its share', async () => {
    const many = Array.from({ length: 48 }, (_, i) => `p${String(i).padStart(2, '0')}`);
    await renderHook(() => useOverviewTopics('https://core.example', many, jest.fn(), jest.fn()));
    // Home's long list leaves the reserve free, so an opened page is live.
    expect(mockSubscribed).toHaveLength(40);
    await renderHook(() => useOverviewTopics('https://core.example', ['zz'], jest.fn(), jest.fn()));
    expect(mockSubscribed).toContain('project:zz');
    // A page of a project Home waits for takes it out of the queue.
    await renderHook(() =>
      useOverviewTopics('https://core.example', ['p47'], jest.fn(), jest.fn()),
    );
    expect(mockSubscribed).toContain('project:p47');
  });

  it('returns a reserved topic once the page leaves and Home is past its share', async () => {
    const many = Array.from({ length: 48 }, (_, i) => `p${String(i).padStart(2, '0')}`);
    await renderHook(() => useOverviewTopics('https://core.example', many, jest.fn(), jest.fn()));
    const page = await renderHook(() =>
      useOverviewTopics('https://core.example', ['p47'], jest.fn(), jest.fn()),
    );
    expect(mockSubscribed).toContain('project:p47');
    await page.unmount();
    // Otherwise every page visit would use up the reserve for good.
    expect(mockUnsubscribed).toEqual(['project:p47']);
  });

  it("keeps a topic within Home's share when a page of that project leaves", async () => {
    const many = Array.from({ length: 48 }, (_, i) => `p${String(i).padStart(2, '0')}`);
    await renderHook(() => useOverviewTopics('https://core.example', many, jest.fn(), jest.fn()));
    await renderHook(() =>
      useOverviewTopics('https://core.example', ['p47'], jest.fn(), jest.fn()),
    );
    const page = await renderHook(() =>
      useOverviewTopics('https://core.example', ['p00'], jest.fn(), jest.fn()),
    );
    await page.unmount();
    // p00 was Home's own, not the reserve's.
    expect(mockUnsubscribed).toEqual([]);
  });

  it('gives a freed topic to a project that waited past the cap', async () => {
    const many = Array.from({ length: 41 }, (_, i) => `p${String(i).padStart(2, '0')}`);
    const first = await renderHook(() =>
      useOverviewTopics('https://core.example', many.slice(0, 20), jest.fn(), jest.fn()),
    );
    await renderHook(() =>
      useOverviewTopics('https://core.example', many.slice(20), jest.fn(), jest.fn()),
    );
    expect(mockSubscribed).toHaveLength(40);
    expect(mockSubscribed).not.toContain('project:p40');
    await first.unmount();
    expect(mockSubscribed).toContain('project:p40');
  });

  it('does not promote a waiting project of the view that detaches', async () => {
    // 41 projects: the last one waits. Unmounting must not subscribe it on its
    // way out only to release it again.
    const many = Array.from({ length: 41 }, (_, i) => `p${String(i).padStart(2, '0')}`);
    const home = await renderHook(() =>
      useOverviewTopics('https://core.example', many, jest.fn(), jest.fn()),
    );
    expect(mockSubscribed).not.toContain('project:p40');
    await home.unmount();
    expect(mockSubscribed).not.toContain('project:p40');
  });

  it('lets a resync of one topic replay only that topic', async () => {
    const events: DomainEvent[] = [];
    await renderHook(() =>
      useOverviewTopics('https://core.example', ['p1', 'p2'], (e) => events.push(e), jest.fn()),
    );
    const other: DomainEvent = { t: 'choices.answered', sessionId: 's2', rev: 3 };
    mockSinks.get('project:p2')!.event(other);
    mockSinks.get('project:p1')!.resync();
    // p2 was not resynced, so its views read nothing and must not see the
    // same revision twice.
    mockSinks.get('project:p2')!.event(other);
    expect(events).toEqual([other]);
  });

  it('keeps one hub per server while views of two servers are mounted', async () => {
    await renderHook(() => useOverviewTopics('https://a.example', ['p1'], jest.fn(), jest.fn()));
    await renderHook(() => useOverviewTopics('https://b.example', ['p1'], jest.fn(), jest.fn()));
    await renderHook(() => useOverviewTopics('https://a.example', ['p1'], jest.fn(), jest.fn()));
    // The second view of server A shares its topic instead of subscribing again.
    expect(mockSubscribed).toEqual(['project:p1', 'project:p1']);
  });

  it('starts from an empty store for another account', async () => {
    const events: DomainEvent[] = [];
    const first = await renderHook(() =>
      useOverviewTopics('https://core.example', ['p1'], (e) => events.push(e), jest.fn()),
    );
    mockSinks.get('project:p1')!.event(answered(5));
    await first.unmount();
    mockAccount += 1;
    await renderHook(() =>
      useOverviewTopics('https://core.example', ['p1'], (e) => events.push(e), jest.fn()),
    );
    // The other account's gate never saw revision 5.
    mockSinks.get('project:p1')!.event(answered(5));
    expect(events).toEqual([answered(5), answered(5)]);
  });

  it('moves a view that stays mounted to the new account', async () => {
    const events: DomainEvent[] = [];
    await renderHook(() =>
      useOverviewTopics('https://core.example', ['p1'], (e) => events.push(e), jest.fn()),
    );
    const before = mockSinks.get('project:p1')!;
    before.event(answered(5));
    await act(() => {
      mockAccount += 1;
      for (const listener of mockAccountListeners) listener();
    });
    // The old account's topic is released and the new account subscribes its own.
    expect(mockUnsubscribed).toEqual(['project:p1']);
    expect(mockSinks.get('project:p1')).not.toBe(before);
    mockSinks.get('project:p1')!.event(answered(5));
    expect(events).toEqual([answered(5), answered(5)]);
  });

  const switchAccount = async (to: number) =>
    await act(() => {
      mockAccount = to;
      for (const listener of mockAccountListeners) listener();
    });

  it('shares one store per server and account, and starts empty after a switch', async () => {
    const account = mockAccount;
    const topics = await renderHook(() =>
      useOverviewTopics('https://core.example', ['p1'], jest.fn(), jest.fn()),
    );
    const store = (await renderHook(() => useOverviewStore('https://core.example'))).result.current;
    expect((await renderHook(() => useOverviewStore('https://core.example'))).result.current).toBe(
      store,
    );
    const mounted = await renderHook(() => useOverviewStore('https://core.example'));
    await switchAccount(account + 1);
    // Another account never sees the previous one's sessions.
    expect(mounted.result.current).not.toBe(store);
    // The view moved to the other account, so nothing kept following the
    // first one's events: coming back starts empty.
    await switchAccount(account);
    expect(mounted.result.current).not.toBe(store);
    await topics.unmount();
  });

  // A store nothing holds stopped following events; a page opened later
  // would show a copy that missed them.
  it('drops the store once nothing holds it', async () => {
    const topics = await renderHook(() =>
      useOverviewTopics('https://core.example', ['p1'], jest.fn(), jest.fn()),
    );
    const view = await renderHook(() => useOverviewStore('https://core.example'));
    const store = view.result.current;
    await topics.unmount();
    // The page still shows it; its next subscription brings it up to date.
    const again = await renderHook(() => useOverviewStore('https://core.example'));
    expect(again.result.current).toBe(store);
    await again.unmount();
    await view.unmount();
    expect(
      (await renderHook(() => useOverviewStore('https://core.example'))).result.current,
    ).not.toBe(store);
  });

  // One screen replaces another in a single commit, each the only holder: the
  // old one's release must not send the new one chasing dropped stores.
  it('keeps the store when the only view holding it is replaced', async () => {
    const seen: unknown[] = [];
    const Screen = () => {
      seen.push(useOverviewStore('https://core.example'));
      return null;
    };
    const ScreenX = () => createElement(Screen);
    const ScreenY = () => createElement(Screen);
    const view = await render(createElement(ScreenX));
    const first = seen.at(-1);
    await view.rerender(createElement(ScreenY));
    expect(seen.at(-1)).toBe(first);
    expect((await renderHook(() => useOverviewStore('https://core.example'))).result.current).toBe(
      first,
    );
    await view.unmount();
  });

  // A page whose project changes re-attaches; the store it renders must be
  // the one the live topics still apply events to.
  it('moves a view to the store its hub feeds when its projects change', async () => {
    const { result, rerender } = await renderHook(
      ({ ids }: { ids: string[] }) => {
        useOverviewTopics('https://core.example', ids, jest.fn(), jest.fn());
        return useOverviewStore('https://core.example');
      },
      { initialProps: { ids: ['p1'] } },
    );
    await rerender({ ids: ['p2'] });
    const store = result.current;
    await act(() =>
      store.applyProjects(store.beginRead(), [{ id: 'p2', state: 'cloning' } as ProjectRecord], {
        covers: (p) => p.id === 'p2',
      }),
    );
    await act(() =>
      mockSinks.get('project:p2')!.event({
        t: 'sandbox.lifecycle',
        projectId: 'p2',
        rev: 1,
        state: 'active',
      }),
    );
    expect(result.current.project('p2')?.state).toBe('active');
  });

  it("drops a signed-out account's store once no view holds it", async () => {
    const account = mockAccount;
    const view = await renderHook(() => useOverviewStore('https://core.example'));
    const store = view.result.current;
    await view.unmount();
    await act(() => {
      mockAccount += 1;
      for (const listener of mockAccountListeners) listener();
    });
    mockAccount = account;
    // Signing back in must not show the sessions kept from before.
    expect(
      (await renderHook(() => useOverviewStore('https://core.example'))).result.current,
    ).not.toBe(store);
  });

  it('subscribes nothing without a server or projects', async () => {
    await renderHook(() =>
      useOverviewTopics(
        null,
        ['p1'],
        () => undefined,
        () => undefined,
      ),
    );
    await renderHook(() =>
      useOverviewTopics(
        'https://core.example',
        [],
        () => undefined,
        () => undefined,
      ),
    );
    expect(mockSinks.size).toBe(0);
  });
});

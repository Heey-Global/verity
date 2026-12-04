import {
  LIVE_MAX_TOPIC_SUBSCRIPTIONS,
  type DomainEvent,
  type LiveServerFrame,
} from '@verity/events';
import type { SequencedEvent } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import { DomainEventBus } from './domain-events.js';
import { LiveHub, type LiveSessionRef, type LiveSocket } from './live-hub.js';

class FakeSocket implements LiveSocket {
  readyState = 1;
  bufferedAmount = 0;
  readonly frames: LiveServerFrame[] = [];
  private readonly listeners = new Map<string, ((data?: unknown) => void)[]>();
  send(data: string): void {
    this.frames.push(JSON.parse(data) as LiveServerFrame);
  }
  close(): void {
    this.readyState = 3;
    this.emit('close');
  }
  terminate(): void {
    this.readyState = 3;
  }
  ping(): void {}
  on(event: string, listener: (data?: unknown) => void): unknown {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }
  emit(event: string, data?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(data);
  }
  async client(frame: object): Promise<void> {
    this.emit('message', JSON.stringify(frame));
    await vi.waitFor(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  of<K extends LiveServerFrame['k']>(k: K): Extract<LiveServerFrame, { k: K }>[] {
    return this.frames.filter(
      (frame): frame is Extract<LiveServerFrame, { k: K }> => frame.k === k,
    );
  }
}

const noBus = {
  subscribe: () => () => undefined,
  subscribeAll: () => () => undefined,
};

const lifecycle = (projectId: string, rev: number): DomainEvent => ({
  t: 'sandbox.lifecycle',
  projectId,
  rev,
  state: 'active',
});

function world({ topics = true, now }: { topics?: boolean; now?: () => number } = {}) {
  const domainEvents = topics ? new DomainEventBus() : undefined;
  const sessions = new Map<string, LiveSessionRef>([
    ['s1', { sessionId: 's1', projectId: 'p1' }],
    ['s2', { sessionId: 's2', projectId: 'p2' }],
  ]);
  // alice may read p1; bob may read p1 and p2.
  const readable = new Map([
    ['alice', new Set(['p1'])],
    ['bob', new Set(['p1', 'p2'])],
  ]);
  let sessionReadsFail = false;
  const hub = new LiveHub({
    bus: noBus,
    store: {
      getSession: async (id) => {
        if (sessionReadsFail) throw new Error('store unavailable');
        return sessions.get(id);
      },
      getEventsAfter: async (): Promise<SequencedEvent[]> => [],
    },
    access: {
      canReadSession: async (userId, session) =>
        userId === undefined ||
        (session.projectId !== null && (readable.get(userId)?.has(session.projectId) ?? false)),
      overviewScope: async (userId) =>
        userId === undefined
          ? { all: true }
          : {
              all: false,
              projectIds: new Set(readable.get(userId) ?? []),
              // root administers the server and reads no project.
              unassigned: userId === 'root',
            },
      // bob may work with code; alice only reads.
      holdsCode: async (userId) => userId === 'bob',
    },
    domainEvents,
    ...(now === undefined ? {} : { now }),
  });
  const connect = (userId?: string): FakeSocket => {
    const socket = new FakeSocket();
    hub.attach(socket, { userId, deviceId: `${userId ?? 'op'}-device` });
    return socket;
  };
  return {
    hub,
    bus: domainEvents,
    readable,
    connect,
    failSessionReads: () => {
      sessionReadsFail = true;
    },
  };
}

describe('LiveHub domain-event topics', () => {
  it('offers topics only when a bus is wired', () => {
    const withBus = world();
    expect(withBus.connect('alice').of('ready')[0]?.topics).toBe(true);
    const without = world({ topics: false });
    const socket = without.connect('alice');
    expect(socket.of('ready')[0]?.topics).toBeUndefined();
    withBus.hub.close();
    without.hub.close();
  });

  it('refuses topic frames when no bus is wired', async () => {
    const w = world({ topics: false });
    const socket = w.connect('alice');
    await socket.client({ k: 'topics.sub', topics: [{ topic: 'project:p1' }] });
    expect(socket.of('error')).toEqual([{ k: 'error', message: 'topics unavailable' }]);
    w.hub.close();
  });

  it('delivers the events of readable topics and refuses the others', async () => {
    const w = world();
    const socket = w.connect('alice');
    await socket.client({
      k: 'topics.sub',
      topics: [
        { topic: 'project:p1' },
        { topic: 'project:p2' },
        { topic: 'session:s1' },
        { topic: 'session:s2' },
        { topic: 'user:alice' },
        { topic: 'user:bob' },
      ],
    });
    expect(socket.of('topic_ended').map(({ topic, reason }) => [topic, reason])).toEqual(
      expect.arrayContaining([
        ['project:p2', 'forbidden'],
        ['session:s2', 'forbidden'],
        ['user:bob', 'forbidden'],
      ]),
    );
    expect(socket.of('topic_ended')).toHaveLength(3);
    w.bus!.publish('project:p1', lifecycle('p1', 1));
    w.bus!.publish('project:p2', lifecycle('p2', 1));
    expect(socket.of('domain').map(({ topic }) => topic)).toEqual(['project:p1']);
    w.hub.close();
  });

  // The server's conditions name its secret store and Updater; the session
  // list shows them to administrators alone, and so must the topic.
  it('delivers server attention to administrators and the single operator only', async () => {
    const w = world();
    const root = w.connect('root');
    const alice = w.connect('alice');
    const operator = w.connect();
    for (const socket of [root, alice, operator])
      await socket.client({
        k: 'topics.sub',
        topics: [{ topic: 'server:attention' }, { topic: 'server:other' }],
      });
    w.bus!.publish('server:attention', { t: 'server.attention', rev: 1, attention: [] });
    for (const socket of [root, operator]) {
      expect(socket.of('domain').map(({ topic }) => topic)).toEqual(['server:attention']);
      expect(socket.of('topic_ended').map(({ topic }) => topic)).toEqual(['server:other']);
    }
    expect(alice.of('domain')).toEqual([]);
    expect(alice.of('topic_ended').map(({ topic, reason }) => [topic, reason])).toEqual(
      expect.arrayContaining([
        ['server:attention', 'forbidden'],
        ['server:other', 'forbidden'],
      ]),
    );
    w.hub.close();
  });

  // Findings are the code's business (ADR 0023 §1). The row is published once
  // for every viewer, so without this a reader would hear of new vulnerable
  // packages over the live channel that `GET /sessions` leaves out for them.
  it('tells only Code holders that a session found new vulnerable packages', async () => {
    const w = world();
    const alice = w.connect('alice');
    const bob = w.connect('bob');
    for (const socket of [alice, bob])
      await socket.client({ k: 'topics.sub', topics: [{ topic: 'session:s1' }] });
    const finding = { code: 'vulnerability_new', message: '2 new vulnerable packages' };
    const other = { code: 'sandbox_disconnected', message: 'Sandbox disconnected' };
    const summary = (attention: object[]): DomainEvent => ({
      t: 'session.summary',
      sessionId: 's1',
      rev: 1,
      patch: { name: 'Fix', attention },
    });
    w.bus!.publish('session:s1', summary([finding, other]));
    w.bus!.publish('session:s1', summary([finding]));
    const patches = (socket: FakeSocket) =>
      vi.waitFor(() => {
        const sent = socket.of('domain').map(({ event }) => (event as { patch: object }).patch);
        expect(sent).toHaveLength(2);
        return sent;
      });
    expect(await patches(bob)).toEqual([
      { name: 'Fix', attention: [finding, other] },
      { name: 'Fix', attention: [finding] },
    ]);
    expect(await patches(alice)).toEqual([{ name: 'Fix', attention: [other] }, { name: 'Fix' }]);
    w.hub.close();
  });

  // The project collection carries every project; a subscriber learning of a
  // project it may not read would learn that the project exists.
  it('delivers each project of the collection only to those who may read it', async () => {
    const w = world();
    const alice = w.connect('alice');
    const bob = w.connect('bob');
    await alice.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    await bob.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    expect(alice.of('topic_ended')).toEqual([]);
    const listed = (projectId: string, rev: number): DomainEvent => ({
      t: 'project.listed',
      projectId,
      rev,
    });
    w.bus!.publish('collection:projects', listed('p2', 1));
    w.bus!.publish('collection:projects', listed('p1', 2));
    w.bus!.publish('collection:projects', { t: 'project.unlisted', projectId: 'p2', rev: 3 });
    w.bus!.publish('collection:projects', {
      t: 'project.unlisted',
      projectId: 'p1',
      rev: 4,
      gone: true,
    });
    await vi.waitFor(() => expect(bob.of('domain')).toHaveLength(4));
    await vi.waitFor(() => expect(alice.of('domain')).toHaveLength(2));
    // In publication order.
    expect(alice.of('domain').map(({ event }) => event.rev)).toEqual([2, 4]);
    expect(bob.of('domain').map(({ event }) => event.rev)).toEqual([1, 2, 3, 4]);
    w.hub.close();
  });

  // The scope is cached; a project created a moment ago is not in it yet, and
  // its creator's other devices must still list it.
  it('reads the scope anew for a project the cached one does not hold', async () => {
    const w = world();
    const alice = w.connect('alice');
    await alice.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    w.bus!.publish('collection:projects', { t: 'project.listed', projectId: 'p1', rev: 1 });
    await vi.waitFor(() => expect(alice.of('domain')).toHaveLength(1));
    w.readable.get('alice')!.add('p3');
    w.bus!.publish('collection:projects', { t: 'project.listed', projectId: 'p3', rev: 2 });
    await vi.waitFor(() => expect(alice.of('domain')).toHaveLength(2));
    w.hub.close();
  });

  // A deleted project takes its memberships along: its former readers must
  // still drop it, and nobody else may learn that it existed.
  it('tells who held a project that it left, even after losing access to it', async () => {
    let clock = Date.now();
    const w = world({ now: () => clock });
    const alice = w.connect('alice');
    const bob = w.connect('bob');
    await alice.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    await bob.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    w.bus!.publish('collection:projects', { t: 'project.listed', projectId: 'p2', rev: 1 });
    await vi.waitFor(() => expect(bob.of('domain')).toHaveLength(1));
    w.readable.get('bob')!.delete('p2');
    // Long after the cached scope expired.
    clock += 60_000;
    w.bus!.publish('collection:projects', {
      t: 'project.unlisted',
      projectId: 'p2',
      rev: 2,
      gone: true,
    });
    await vi.waitFor(() => expect(bob.of('domain')).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(alice.of('domain')).toEqual([]);
    w.hub.close();
  });

  // Every device of a user receives the same event at once; one scope read
  // serves them all.
  it('reads a scope once for all devices of a user', async () => {
    const w = world();
    const read = vi.spyOn(w.hub.deps.access, 'overviewScope');
    const phone = w.connect('alice');
    const tablet = w.connect('alice');
    await phone.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    await tablet.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    read.mockClear();
    // A project of someone else: both devices miss it in the cached scope and
    // ask for a fresh one.
    w.bus!.publish('collection:projects', { t: 'project.listed', projectId: 'p2', rev: 1 });
    w.bus!.publish('collection:projects', { t: 'project.listed', projectId: 'p1', rev: 2 });
    await vi.waitFor(() => expect(tablet.of('domain')).toHaveLength(1));
    await vi.waitFor(() => expect(phone.of('domain')).toHaveLength(1));
    expect(read).toHaveBeenCalledTimes(1);
    w.hub.close();
  });

  // A rights check that fails must not drop a record the client needed
  // silently: it reads its snapshot again.
  it('asks for a resync when it cannot decide who receives a record', async () => {
    const w = world();
    const alice = w.connect('alice');
    await alice.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    vi.spyOn(w.hub.deps.access, 'overviewScope').mockRejectedValueOnce(new Error('db down'));
    w.bus!.publish('collection:projects', { t: 'project.listed', projectId: 'p9', rev: 1 });
    await vi.waitFor(() =>
      expect(
        alice.of('resync').filter(({ topic }) => topic === 'collection:projects'),
      ).toHaveLength(2),
    );
    expect(alice.of('domain')).toEqual([]);
    w.hub.close();
  });

  // The scope read on subscribing is what a later deletion asks who held the
  // project, when no other event has read it before.
  it('tells holders of a deleted project without any event before it', async () => {
    let clock = Date.now();
    const w = world({ now: () => clock });
    const bob = w.connect('bob');
    await bob.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    w.readable.get('bob')!.delete('p2');
    clock += 60_000;
    w.bus!.publish('collection:projects', {
      t: 'project.unlisted',
      projectId: 'p2',
      rev: 1,
      gone: true,
    });
    await vi.waitFor(() => expect(bob.of('domain')).toHaveLength(1));
    w.hub.close();
  });

  // A project of someone else is listed for every user who cannot read it;
  // a scope read after the event already shows that, without another read.
  it('reads no scope again when the cached one began after the event', async () => {
    const w = world();
    // Another device keeps the stay open, so this one resumes by replay.
    w.connect('alice');
    const alice = w.connect('alice');
    const read = vi.spyOn(w.hub.deps.access, 'overviewScope');
    const before = w.bus!.head;
    w.bus!.publish('collection:projects', { t: 'project.listed', projectId: 'p2', rev: 1 });
    w.bus!.publish('collection:projects', { t: 'project.listed', projectId: 'p1', rev: 2 });
    // Subscribing reads the scope after both were published, then replays them.
    await alice.client({
      k: 'topics.sub',
      topics: [{ topic: 'collection:projects', cursor: before }],
    });
    await vi.waitFor(() => expect(alice.of('domain')).toHaveLength(1));
    expect(alice.of('domain')[0]!.event).toMatchObject({ projectId: 'p1' });
    expect(read).toHaveBeenCalledTimes(1);
    w.hub.close();
  });

  // Any scope read after a deletion lacks the project; one forced by someone
  // else's new project must not decide who hears that it is gone.
  it('tells holders of a deleted project when a later read no longer holds it', async () => {
    const w = world();
    const bob = w.connect('bob');
    await bob.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    w.readable.get('bob')!.delete('p2');
    // Someone else's project forces a fresh read, which no longer holds p2.
    w.bus!.publish('collection:projects', { t: 'project.listed', projectId: 'p9', rev: 1 });
    w.bus!.publish('collection:projects', {
      t: 'project.unlisted',
      projectId: 'p2',
      rev: 2,
      gone: true,
    });
    await vi.waitFor(() => expect(bob.of('domain')).toHaveLength(1));
    expect(bob.of('domain')[0]!.event).toMatchObject({ projectId: 'p2' });
    w.hub.close();
  });

  // Who held what is kept only while the user is connected: a project they
  // lost access to while away is not announced to them as theirs.
  it('forgets who held what once the last connection of a user closes', async () => {
    let clock = Date.now();
    const w = world({ now: () => clock });
    const first = w.connect('bob');
    await first.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    first.close();
    w.readable.get('bob')!.delete('p2');
    // Well within the time a scope stays cached.
    clock += 1_000;
    const again = w.connect('bob');
    await again.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    w.bus!.publish('collection:projects', {
      t: 'project.unlisted',
      projectId: 'p2',
      rev: 1,
      gone: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(again.of('domain')).toEqual([]);
    w.hub.close();
  });

  // A scope read that answers after the user left must not come back from
  // the cache without telling who held what.
  it('knows who held what after a reconnect that a late read raced', async () => {
    let clock = Date.now();
    const w = world({ now: () => clock });
    let answer!: () => void;
    const access = w.hub.deps.access;
    const readNow = access.overviewScope.bind(access);
    vi.spyOn(access, 'overviewScope').mockImplementationOnce(
      (userId) => new Promise((resolve) => (answer = () => void readNow(userId).then(resolve))),
    );
    const first = w.connect('bob');
    void first.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    await vi.waitFor(() => expect(answer).toBeDefined());
    first.close();
    answer();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const again = w.connect('bob');
    await again.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    w.readable.get('bob')!.delete('p2');
    // The deletion comes after the cached scope expired.
    clock += 60_000;
    w.bus!.publish('collection:projects', {
      t: 'project.unlisted',
      projectId: 'p2',
      rev: 1,
      gone: true,
    });
    await vi.waitFor(() => expect(again.of('domain')).toHaveLength(1));
    w.hub.close();
  });

  // A read begun before the user left describes that stay: answering once
  // they are back, it must not note a project they lost while away.
  it('ignores a read begun before the user left, even after they returned', async () => {
    let clock = Date.now();
    const w = world({ now: () => clock });
    let answer!: () => void;
    const access = w.hub.deps.access;
    const readNow = access.overviewScope.bind(access);
    vi.spyOn(access, 'overviewScope').mockImplementationOnce(async (userId) => {
      const stale = await readNow(userId);
      return new Promise((resolve) => (answer = () => resolve(stale)));
    });
    const first = w.connect('bob');
    void first.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    await vi.waitFor(() => expect(answer).toBeDefined());
    first.close();
    w.readable.get('bob')!.delete('p2');
    const again = w.connect('bob');
    await again.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    answer();
    await new Promise((resolve) => setTimeout(resolve, 10));
    clock += 60_000;
    w.bus!.publish('collection:projects', {
      t: 'project.unlisted',
      projectId: 'p2',
      rev: 1,
      gone: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(again.of('domain')).toEqual([]);
    w.hub.close();
  });

  // Closing a socket can follow a revocation that already detached it; the
  // user's other device must keep what it held.
  it('counts a connection leaving only once', async () => {
    let clock = Date.now();
    const w = world({ now: () => clock });
    const phone = w.connect('bob');
    const tablet = w.connect('bob');
    await phone.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    await tablet.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    // A revocation detaches the phone, and its socket closing detaches it again.
    const connections = (w.hub as unknown as { connections: Set<{ socket: unknown }> }).connections;
    const phoneConnection = [...connections].find((connection) => connection.socket === phone)!;
    w.hub.detach(phoneConnection as never);
    w.hub.detach(phoneConnection as never);
    w.readable.get('bob')!.delete('p2');
    clock += 60_000;
    w.bus!.publish('collection:projects', {
      t: 'project.unlisted',
      projectId: 'p2',
      rev: 1,
      gone: true,
    });
    await vi.waitFor(() => expect(tablet.of('domain')).toHaveLength(1));
    w.hub.close();
  });

  // Who held what is forgotten when a user's last device leaves; replaying
  // to a new stay would withhold a project that left meanwhile.
  it('answers a new stay resuming the collection with a resync, not a replay', async () => {
    const w = world();
    const phone = w.connect('bob');
    await phone.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    const cursor = w.bus!.head;
    phone.close();
    w.bus!.publish('collection:projects', {
      t: 'project.unlisted',
      projectId: 'p2',
      rev: 1,
      gone: true,
    });
    const back = w.connect('bob');
    await back.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects', cursor }] });
    expect(back.of('resync').map(({ topic }) => topic)).toEqual(['collection:projects']);
    expect(back.of('domain')).toEqual([]);

    // A device that joins a stay another one keeps open resumes as before.
    const tablet = w.connect('bob');
    const resumeAt = w.bus!.head;
    w.bus!.publish('collection:projects', { t: 'project.listed', projectId: 'p1', rev: 2 });
    await tablet.client({
      k: 'topics.sub',
      topics: [{ topic: 'collection:projects', cursor: resumeAt }],
    });
    await vi.waitFor(() => expect(tablet.of('domain')).toHaveLength(1));
    expect(tablet.of('resync')).toEqual([]);
    w.hub.close();
  });

  // The server decided the change for that person; nobody else may learn of
  // it, and a scope cached before the change must not hold it back.
  it("delivers a change of one person's access to that person alone", async () => {
    const w = world();
    const alice = w.connect('alice');
    const bob = w.connect('bob');
    await alice.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    await bob.client({ k: 'topics.sub', topics: [{ topic: 'collection:projects' }] });
    w.bus!.publish('collection:projects', {
      t: 'project.listed',
      projectId: 'p2',
      rev: 1,
      userId: 'alice',
    });
    await vi.waitFor(() => expect(alice.of('domain')).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(bob.of('domain')).toEqual([]);
    w.hub.close();
  });

  it('refuses a collection it does not know', async () => {
    const w = world();
    const alice = w.connect('alice');
    await alice.client({ k: 'topics.sub', topics: [{ topic: 'collection:sessions' }] });
    expect(alice.of('topic_ended')).toEqual([
      expect.objectContaining({ topic: 'collection:sessions', reason: 'forbidden' }),
    ]);
    w.hub.close();
  });

  it('replays missed events from the cursor and asks for a resync on a gap', async () => {
    const w = world();
    const first = w.bus!.publish('project:p1', lifecycle('p1', 1));
    w.bus!.publish('project:p1', lifecycle('p1', 2));
    const socket = w.connect('bob');
    await socket.client({
      k: 'topics.sub',
      topics: [
        { topic: 'project:p1', cursor: first.cursor },
        { topic: 'project:p2', cursor: 1 },
      ],
    });
    expect(socket.of('domain').map(({ event }) => event)).toEqual([lifecycle('p1', 2)]);
    expect(socket.of('resync')).toEqual([
      { k: 'resync', topic: 'project:p2', cursor: w.bus!.head },
    ]);
    w.hub.close();
  });

  it('answers a subscription without a cursor with a resync once it is live', async () => {
    // The client reads its snapshot on this resync. Were it to read before the
    // subscription is live (authorization is async), a change published in
    // between would be in neither the snapshot nor the stream.
    const w = world();
    const socket = w.connect('alice');
    await socket.client({ k: 'topics.sub', topics: [{ topic: 'project:p1' }] });
    expect(socket.of('resync')).toEqual([
      { k: 'resync', topic: 'project:p1', cursor: w.bus!.head },
    ]);
    const record = w.bus!.publish('project:p1', lifecycle('p1', 1));
    expect(socket.of('domain').map(({ cursor }) => cursor)).toEqual([record.cursor]);
    w.hub.close();
  });

  it('rechecks topics even when rechecking session streams fails', async () => {
    const w = world();
    const socket = w.connect('bob');
    await socket.client({ k: 'sub', ch: 'session', id: 's2' });
    await socket.client({ k: 'topics.sub', topics: [{ topic: 'project:p2' }] });
    w.failSessionReads();
    w.readable.set('bob', new Set(['p1']));
    w.hub.authorizationChanged({ userId: 'bob' });
    await vi.waitFor(() =>
      expect(socket.of('topic_ended')).toEqual([
        { k: 'topic_ended', topic: 'project:p2', reason: 'forbidden' },
      ]),
    );
    w.hub.close();
  });

  it('fails closed when a recheck cannot decide', async () => {
    const w = world();
    const socket = w.connect('bob');
    await socket.client({ k: 'topics.sub', topics: [{ topic: 'project:p2' }] });
    w.readable.delete('bob');
    w.readable.set('bob', {
      has: () => {
        throw new Error('membership store unavailable');
      },
    } as unknown as Set<string>);
    w.hub.authorizationChanged({ userId: 'bob' });
    await vi.waitFor(() => expect(socket.of('topic_ended')).toHaveLength(1));
    expect(socket.of('topic_ended')[0]).toMatchObject({ topic: 'project:p2', reason: 'error' });
    w.hub.close();
  });

  it('ends a topic whose access was revoked while the socket stayed open', async () => {
    const w = world();
    const socket = w.connect('bob');
    await socket.client({ k: 'topics.sub', topics: [{ topic: 'project:p2' }] });
    w.readable.set('bob', new Set(['p1']));
    w.hub.authorizationChanged({ userId: 'bob' });
    await vi.waitFor(() => expect(socket.of('topic_ended')).toHaveLength(1));
    expect(socket.of('topic_ended')[0]).toMatchObject({ topic: 'project:p2', reason: 'forbidden' });
    w.bus!.publish('project:p2', lifecycle('p2', 1));
    expect(socket.of('domain')).toEqual([]);
    w.hub.close();
  });

  it('stops delivery after unsubscribe and when the socket closes', async () => {
    const w = world();
    const socket = w.connect('alice');
    await socket.client({ k: 'topics.sub', topics: [{ topic: 'project:p1' }] });
    await socket.client({ k: 'topics.unsub', topics: ['project:p1'] });
    w.bus!.publish('project:p1', lifecycle('p1', 1));
    expect(socket.of('domain')).toEqual([]);

    const other = w.connect('alice');
    await other.client({ k: 'topics.sub', topics: [{ topic: 'project:p1' }] });
    other.close();
    w.bus!.publish('project:p1', lifecycle('p1', 2));
    expect(other.of('domain')).toEqual([]);
    w.hub.close();
  });

  it('bounds the topics one connection may hold', async () => {
    const w = world();
    const socket = w.connect();
    const topics = Array.from({ length: LIVE_MAX_TOPIC_SUBSCRIPTIONS }, (_, i) => ({
      topic: `user:u${String(i)}`,
    }));
    await socket.client({ k: 'topics.sub', topics });
    await socket.client({ k: 'topics.sub', topics: [{ topic: 'user:one-too-many' }] });
    expect(socket.of('topic_ended')).toEqual([
      { k: 'topic_ended', topic: 'user:one-too-many', reason: 'limit' },
    ]);
    w.hub.close();
  });

  it('asks again once a socket drains, even when the topic stays quiet', async () => {
    // A one-shot event (a new permission request) dropped after the first
    // resync must not wait for some later event on the topic.
    const w = world();
    const socket = w.connect('alice');
    await socket.client({ k: 'topics.sub', topics: [{ topic: 'project:p1' }] });
    socket.frames.length = 0;
    socket.bufferedAmount = Number.MAX_SAFE_INTEGER;
    w.bus!.publish('project:p1', lifecycle('p1', 1));
    w.bus!.publish('project:p1', lifecycle('p1', 2));
    expect(socket.of('resync')).toHaveLength(1);
    socket.bufferedAmount = 0;
    await vi.waitFor(() => expect(socket.of('resync')).toHaveLength(2));
    expect(socket.of('resync')[1]).toEqual({
      k: 'resync',
      topic: 'project:p1',
      cursor: w.bus!.head,
    });
    w.hub.close();
  });

  it('asks a socket that fell behind to resync instead of queueing frames', async () => {
    const w = world();
    const socket = w.connect('alice');
    await socket.client({ k: 'topics.sub', topics: [{ topic: 'project:p1' }] });
    socket.frames.length = 0;
    socket.bufferedAmount = Number.MAX_SAFE_INTEGER;
    const dropped = w.bus!.publish('project:p1', lifecycle('p1', 1));
    w.bus!.publish('project:p1', lifecycle('p1', 2));
    expect(socket.of('domain')).toEqual([]);
    expect(socket.of('resync')).toEqual([
      { k: 'resync', topic: 'project:p1', cursor: dropped.cursor },
    ]);
    // Caught up again: one more resync covers what was dropped after the first.
    socket.bufferedAmount = 0;
    const next = w.bus!.publish('project:p1', lifecycle('p1', 3));
    expect(socket.of('resync')).toHaveLength(2);
    expect(socket.of('domain').map(({ cursor }) => cursor)).toEqual([next.cursor]);
    w.hub.close();
  });
});

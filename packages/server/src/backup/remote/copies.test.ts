import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { BackupTokenGrant, BackupTokenRefusal } from '../../uplink-backup-token.js';
import type { BackupState } from '../state.js';
import { RemoteCopies, type RemoteCopiesOptions } from './copies.js';
import { cert, cleanup, fixture } from './fixture.testing.js';

async function setup(options: { hybrid?: boolean } = {}) {
  const f = await fixture(options);
  const world = {
    now: 1_800_000_000_000,
    granted: true as boolean | undefined,
    sealed: true,
    supportsHybrid: true,
    configured: true,
    token: (): Promise<BackupTokenGrant | BackupTokenRefusal> =>
      Promise.resolve({
        origin: f.server.origin,
        token: f.server.token(),
        expiresAt: Date.now() + 600_000,
      }),
  };
  const state = {
    installationId: f.installation,
    keyGeneration: 1,
    repositoryNumber: 1,
    host: f.host,
  } as BackupState;
  const errors: unknown[] = [];
  const check = vi.fn<(asked: boolean) => Promise<void>>().mockResolvedValue();
  const token = vi.fn(() => world.token());
  const remote: RemoteCopiesOptions = {
    stateRoot: join(f.root, 'state'),
    base: f.root,
    uplink: { granted: () => world.granted, check, token, ca: cert },
    current: () => Promise.resolve(world.configured ? state : undefined),
    sealedKey: () => Promise.resolve(world.sealed),
    supportsHybrid: () => Promise.resolve(world.supportsHybrid),
    onError: (error) => errors.push(error),
    now: () => world.now,
  };
  const open = async () => {
    const copies = await RemoteCopies.open(remote);
    cleanup.push(() => copies.close());
    return copies;
  };
  return { ...f, world, state, errors, check, token, open, copies: await open() };
}
const entries = (f: Awaited<ReturnType<typeof setup>>) =>
  [...f.server.repositories.values()].flatMap((repository) =>
    [...repository.entries.values()].flatMap(({ committed }) =>
      committed ? [committed.entry.type] : [],
    ),
  );

it('stays hidden without the entitlement and asks for it at most every ten minutes', async () => {
  const f = await setup();
  f.world.granted = undefined;
  expect(await f.copies.status()).toBeUndefined();
  expect(await f.copies.status()).toBeUndefined();
  expect(f.check).toHaveBeenCalledTimes(1);
  f.world.now += 10 * 60_000;
  await f.copies.status();
  expect(f.check).toHaveBeenCalledTimes(2);
  await expect(f.copies.setEnabled(true)).rejects.toMatchObject({ code: 'not-entitled' });
  f.world.granted = true;
  expect(await f.copies.status()).toEqual({
    enabled: false,
    localHistory: true,
    blocked: null,
    lastCopy: null,
    uploading: null,
    failure: null,
  });
  // Uplink being offline after a restart does not make the location disappear.
  await f.copies.close();
  f.world.granted = undefined;
  expect(await (await f.open()).status()).toBeDefined();
});

it('uploads nothing until switched on, then every new backup once', async () => {
  const f = await setup();
  await f.capture(1, 'one');
  f.copies.trigger();
  await f.copies.settled();
  expect(f.server.received).toEqual([]);
  await f.copies.setEnabled(true);
  await f.copies.settled();
  expect(await f.copies.status()).toMatchObject({
    enabled: true,
    lastCopy: { usedBytes: expect.any(Number) as number },
    uploading: null,
    failure: null,
  });
  const quiet = f.server.requests.length;
  f.copies.trigger();
  await f.copies.settled();
  expect(f.server.requests).toHaveLength(quiet);
  await f.capture(2, 'two');
  f.copies.trigger();
  await f.copies.settled();
  await f.revoke(1, 'removed-phone');
  f.copies.trigger();
  await f.copies.settled();
  expect(entries(f)).toEqual(['snapshot', 'snapshot', 'update']);
  // A restart remembers what was copied.
  await f.copies.close();
  const again = await f.open();
  again.trigger();
  await again.settled();
  expect(entries(f)).toHaveLength(3);
  expect(f.errors).toEqual([]);
});

// The notice belongs to people whose key predates the sealed transfer, and to nobody else.
it.each([
  ['a key that travelled sealed', { sealed: true }, null],
  ['no backup set up yet', { configured: false, sealed: false }, null],
  ['a hybrid key from before sealed transfers', { sealed: false }, 'new-key-required'],
  [
    'a host that cannot make a hybrid key',
    { sealed: false, supportsHybrid: false },
    'server-update-required',
  ],
] as const)('knows whether %s needs replacing', async (_name, change, blocked) => {
  const f = await setup();
  Object.assign(f.world, change);
  expect((await f.copies.status())!.blocked).toBe(blocked);
  const attempt = f.copies.setEnabled(true);
  if (blocked) await expect(attempt).rejects.toMatchObject({ code: blocked });
  else await attempt;
  await f.copies.settled();
  if (blocked) expect((await f.copies.status())!.enabled).toBe(false);
  expect(f.server.received).toEqual([]);
});

it('refuses an X25519 key even when its record claims a sealed transfer', async () => {
  const f = await setup({ hybrid: false });
  await f.capture(1, 'one');
  await expect(f.copies.setEnabled(true)).rejects.toMatchObject({ code: 'new-key-required' });
  expect(f.token).not.toHaveBeenCalled();
});

it('stops before any request once the key was exposed after switching on', async () => {
  const f = await setup();
  await f.copies.setEnabled(true);
  f.world.sealed = false;
  await f.capture(1, 'one');
  f.copies.retry();
  await f.copies.settled();
  expect(await f.copies.status()).toMatchObject({
    blocked: 'new-key-required',
    failure: { code: 'new-key-required' },
  });
  expect(f.token).not.toHaveBeenCalled();
});

it('starts a new remote repository for a new key generation', async () => {
  const f = await setup();
  await f.capture(1, 'one');
  await f.copies.setEnabled(true);
  await f.copies.settled();
  const before = (f.token.mock.calls as unknown[][]).at(-1)![0];
  // The same local repository stands in for the next generation's.
  f.state.keyGeneration = 2;
  f.copies.trigger();
  await f.copies.settled();
  expect((f.token.mock.calls as unknown[][]).at(-1)![0]).not.toBe(before);
  expect(f.server.repositories.size).toBe(2);
});

it('backs off after a failure, keeps its start time and recovers on its own', async () => {
  const f = await setup();
  await f.capture(1, 'one');
  const online = f.world.token;
  f.world.token = () => Promise.reject(new Error('Uplink offline'));
  await f.copies.setEnabled(true);
  await f.copies.settled();
  const since = f.world.now;
  expect((await f.copies.status())!.failure).toEqual({ code: 'unreachable', since });
  f.world.now += 59_000;
  f.copies.trigger();
  await f.copies.settled();
  expect(f.token).toHaveBeenCalledTimes(1);
  f.world.now += 1_000;
  f.copies.trigger();
  await f.copies.settled();
  expect(f.token).toHaveBeenCalledTimes(2);
  expect((await f.copies.status())!.failure).toEqual({ code: 'unreachable', since });
  f.world.token = online;
  f.copies.retry();
  await f.copies.settled();
  expect(await f.copies.status()).toMatchObject({ failure: null });
  expect(entries(f)).toEqual(['snapshot']);
  // A lost connection is expected; it must not fill the log.
  expect(f.errors).toEqual([]);
});

it.each(['not_entitled', 'quota_exceeded', 'unavailable'] as const)(
  'reports the refusal %s without its text',
  async (refusal) => {
    const f = await setup();
    await f.capture(1, 'one');
    f.world.token = () => Promise.resolve(refusal);
    await f.copies.setEnabled(true);
    await f.copies.settled();
    expect((await f.copies.status())!.failure!.code).toBe(
      {
        not_entitled: 'not-entitled',
        quota_exceeded: 'quota-exceeded',
        unavailable: 'service-error',
      }[refusal],
    );
  },
);

it('stops a running upload when switched off and shows no entry for it', async () => {
  const f = await setup();
  await f.capture(1, 'one');
  let reached!: () => void;
  const uploading = new Promise<void>((resolve) => (reached = resolve));
  f.server.intercept((line) => {
    if (line.startsWith('PUT ')) reached();
    return undefined;
  });
  await f.copies.setEnabled(true);
  await uploading;
  await f.copies.setEnabled(false);
  expect(entries(f)).toEqual([]);
  expect(await f.copies.status()).toMatchObject({ enabled: false, uploading: null, failure: null });
});

it('keeps neither a token nor a key in its state', async () => {
  const f = await setup();
  await f.capture(1, 'one');
  await f.copies.setEnabled(true);
  await f.copies.settled();
  const saved = await readFile(join(f.root, 'state', 'remote-copies'), 'utf8');
  for (const secret of ['token-', f.recoveryKey, f.host.signingKey])
    expect(saved).not.toContain(secret);
});

it('does not wait for an unanswered token request when switched off', async () => {
  const f = await setup();
  await f.capture(1, 'one');
  f.world.token = () => new Promise(() => undefined);
  await f.copies.setEnabled(true);
  await vi.waitFor(() => expect(f.token).toHaveBeenCalled());
  await f.copies.setEnabled(false);
  expect(await f.copies.status()).toMatchObject({ enabled: false, failure: null });
});

it('does not finish an upload with a key exposed meanwhile', async () => {
  const f = await setup();
  await f.capture(1, 'one');
  // The key arrives in the clear just before the commit would make the copy visible.
  f.server.intercept((line) => {
    if (!line.endsWith('/catalog')) return undefined;
    f.world.sealed = false;
    f.copies.keyExposed();
    return 'drop-before';
  });
  await f.copies.setEnabled(true);
  await f.copies.settled();
  expect(entries(f)).toEqual([]);
  expect((await f.copies.status())!.failure!.code).toBe('new-key-required');
});

it('changes nothing when the switch cannot be saved, but stops uploading', async () => {
  const f = await setup();
  await f.capture(1, 'one');
  const file = join(f.root, 'state', 'remote-copies');
  const blockWrites = async () => {
    await rm(file, { force: true });
    await mkdir(join(file, 'occupied'), { recursive: true });
  };
  await blockWrites();
  await expect(f.copies.setEnabled(true)).rejects.toThrow();
  f.copies.trigger();
  await f.copies.settled();
  expect(f.server.received).toEqual([]);
  await rm(file, { recursive: true });
  f.world.token = () => new Promise(() => undefined);
  await f.copies.setEnabled(true);
  await vi.waitFor(() => expect(f.token).toHaveBeenCalled());
  await blockWrites();
  await expect(f.copies.setEnabled(false)).rejects.toThrow();
  // Nothing runs any more, and the switch still shows what the disk says.
  await f.copies.settled();
  expect((await f.copies.status())!.enabled).toBe(true);
});

it('starts nothing while switching off is under way', async () => {
  const f = await setup();
  await f.capture(1, 'one');
  const online = f.world.token;
  f.world.token = () => new Promise(() => undefined);
  await f.copies.setEnabled(true);
  await vi.waitFor(() => expect(f.token).toHaveBeenCalled());
  f.world.token = online;
  // The timer or a finished capture may ask at any moment in between.
  const off = f.copies.setEnabled(false);
  const timer = setInterval(() => f.copies.trigger());
  f.copies.trigger();
  await off;
  clearInterval(timer);
  await f.copies.settled();
  expect(f.token).toHaveBeenCalledTimes(1);
  expect(f.server.received).toEqual([]);
});

it('ends up off when switched on and off at once', async () => {
  const f = await setup();
  await f.capture(1, 'one');
  await Promise.all([f.copies.setEnabled(true), f.copies.setEnabled(false)]);
  await f.copies.settled();
  expect((await f.copies.status())!.enabled).toBe(false);
  expect(entries(f)).toEqual([]);
  f.copies.trigger();
  await f.copies.settled();
  expect(entries(f)).toEqual([]);
});

it('starts a new repository when the subscription behind it changed', async () => {
  const f = await setup();
  await f.capture(1, 'one');
  await f.copies.setEnabled(true);
  await f.copies.settled();
  const ids = () => (f.token.mock.calls as unknown[][]).map(([id]) => id as string);
  const old = ids().at(-1)!;
  const online = f.world.token;
  f.world.token = () => (ids().at(-1) === old ? Promise.resolve('foreign_repository') : online());
  await f.capture(2, 'two');
  f.copies.trigger();
  await f.copies.settled();
  expect(ids().at(-1)).not.toBe(old);
  expect(await f.copies.status()).toMatchObject({ failure: null });
  // A service that refuses every ID must not keep this going.
  const before = ids().length;
  f.world.token = () => Promise.resolve('foreign_repository');
  await f.capture(3, 'three');
  f.copies.trigger();
  await f.copies.settled();
  expect(ids()).toHaveLength(before + 2);
  expect((await f.copies.status())!.failure!.code).toBe('service-error');
});

it('names what a remote copy replaces only while both switches say so', async () => {
  const f = await setup();
  await f.capture(4, 'four');
  await expect(f.copies.setLocalHistory(false)).rejects.toMatchObject({ code: 'last-location' });
  await f.copies.setEnabled(true);
  await f.copies.setLocalHistory(false);
  await f.copies.settled();
  expect(f.copies.replacedBelow(1)).toBe(4);
  // Not for another key: its backups were never uploaded.
  expect(f.copies.replacedBelow(2)).toBeUndefined();
  // A failing upload must not move the limit.
  f.world.token = () => Promise.resolve('unavailable');
  await f.capture(5, 'five');
  f.copies.trigger();
  await f.copies.settled();
  expect(f.copies.replacedBelow(1)).toBe(4);
  await f.copies.setEnabled(false);
  expect(f.copies.replacedBelow(1)).toBeUndefined();
  expect((await f.copies.status())!.localHistory).toBe(true);
});

it('asks Uplink again before a retry that someone requested', async () => {
  const f = await setup();
  await f.capture(1, 'one');
  const online = f.world.token;
  f.world.token = () => Promise.resolve('not_entitled');
  await f.copies.setEnabled(true);
  await f.copies.settled();
  expect((await f.copies.status())!.failure!.code).toBe('not-entitled');
  f.check.mockImplementationOnce(() => {
    f.world.token = online;
    return Promise.resolve();
  });
  await f.copies.retryNow();
  await f.copies.settled();
  expect(f.check).toHaveBeenLastCalledWith(true);
  expect(await f.copies.status()).toMatchObject({ failure: null });
});

it('waits a moment for the first answer about the subscription, but not forever', async () => {
  const f = await setup();
  // While Uplink is still connecting, the check does nothing and the answer comes by itself.
  f.world.granted = undefined;
  setTimeout(() => (f.world.granted = true), 100);
  // Settings asks first, the Backup screen a moment later; both need the answer.
  const [settings, screen] = await Promise.all([f.copies.status(), f.copies.status()]);
  expect(settings).toMatchObject({ enabled: false });
  expect(screen).toMatchObject({ enabled: false });

  const offline = await setup();
  offline.world.granted = undefined;
  const started = performance.now();
  expect(await offline.copies.status()).toBeUndefined();
  expect(performance.now() - started).toBeLessThan(6000);
  // Later polls answer at once instead of waiting each time.
  const again = performance.now();
  expect(await offline.copies.status()).toBeUndefined();
  expect(performance.now() - again).toBeLessThan(1000);
});

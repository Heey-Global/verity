import type { Conductor } from '@verity/session';
import { InMemoryEventBus } from '@verity/session';
import { EventStore, createSealableSecretCipher } from '@verity/store';
import { createIsolatedTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BROWSER_SESSION_COOKIE,
  BROWSER_SESSION_IDLE_MS,
  createAuthTokenRegistry,
} from './auth.js';
import type { DevicePairingManager } from './device-pairing.js';
import { buildServer } from './server.js';

const conductor = {} as unknown as Conductor;
const PASSWORD = 'correct-horse-battery';
const origin = { host: 'core.local', origin: 'http://core.local' };
const PAIRING_REQUIRED = { error: 'valid device pairing is required' };

describe('unlocking with the credential a client already holds', () => {
  let ctx: TestDb;
  beforeAll(async () => {
    ctx = await createIsolatedTestDb();
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  async function setup(onSecretUnlocked?: () => Promise<void>) {
    const cipher = createSealableSecretCipher();
    const store = new EventStore(ctx.db, cipher);
    const registry = await createAuthTokenRegistry(store, { enabled: false });
    const consumeBootstrap = vi.fn((token: string) => token === 'one-time-bootstrap');
    const app = buildServer({
      eventStore: store,
      bus: new InMemoryEventBus(),
      conductor,
      secretCipher: cipher,
      devicePairing: { consumeBootstrap } as unknown as DevicePairingManager,
      authRegistry: registry,
      ...(onSecretUnlocked ? { onSecretUnlocked } : {}),
    });
    const init = await app.inject({
      method: 'POST',
      url: '/secret/init',
      headers: { 'x-verity-pairing': 'one-time-bootstrap' },
      payload: { password: PASSWORD, deviceLabel: 'iPhone' },
    });
    expect(init.statusCode).toBe(200);
    cipher.seal();
    consumeBootstrap.mockClear();
    return {
      app,
      cipher,
      registry,
      consumeBootstrap,
      phone: init.json<{ token: string; tokenId: string }>(),
    };
  }

  it('does not turn a browser session into a device bearer', async () => {
    const { app, registry } = await setup();
    try {
      const browser = await registry.mint('Web browser', true);
      // Presented as a bearer on the app route, an expiring browser session used
      // to count as a paired device and came back as a bearer that never expires.
      const unlock = await app.inject({
        method: 'POST',
        url: '/secret/unlock',
        headers: { authorization: `Bearer ${browser.token}` },
        payload: { password: PASSWORD, deviceLabel: 'Laptop' },
      });
      expect(unlock.statusCode).toBe(401);
      expect(unlock.json()).toEqual(PAIRING_REQUIRED);
      expect(await registry.list()).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it('does not turn a device bearer into a browser session', async () => {
    const { app, registry, phone } = await setup();
    try {
      const unlock = await app.inject({
        method: 'POST',
        url: '/secret/unlock/browser',
        headers: { ...origin, authorization: `Bearer ${phone.token}` },
        payload: { password: PASSWORD },
      });
      expect(unlock.statusCode).toBe(401);
      expect(unlock.headers['set-cookie']).toBeUndefined();
      expect((await registry.list()).map(({ id }) => id)).toEqual([phone.tokenId]);
    } finally {
      await app.close();
    }
  });

  it('keeps a browser its session on a manual unlock', async () => {
    const { app, registry } = await setup();
    try {
      const browser = await registry.mint('Web browser', true);
      const unlock = await app.inject({
        method: 'POST',
        url: '/secret/unlock/browser',
        headers: { ...origin, cookie: `${BROWSER_SESSION_COOKIE}=${browser.token}` },
        payload: { password: PASSWORD },
      });
      expect(unlock.statusCode).toBe(200);
      expect(unlock.json()).toMatchObject({ tokenId: browser.id });
      expect(await registry.list()).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it('refuses a device revoked while its unlock was in flight', async () => {
    let revokeDuringActivation: (() => Promise<unknown>) | undefined;
    const { app, registry, phone, consumeBootstrap } = await setup(async () => {
      await revokeDuringActivation?.();
    });
    try {
      revokeDuringActivation = () => registry.revoke(phone.tokenId);
      const unlock = await app.inject({
        method: 'POST',
        url: '/secret/unlock',
        headers: { authorization: `Bearer ${phone.token}` },
        payload: { password: PASSWORD, deviceLabel: 'iPhone' },
      });
      // The bearer it proved itself with was taken away meanwhile; minting a new
      // one on its strength would undo the revocation.
      expect(unlock.statusCode).toBe(401);
      expect(unlock.json()).toEqual(PAIRING_REQUIRED);
      expect(await registry.list()).toEqual([]);
      expect(consumeBootstrap).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('enrolls a re-paired device on its pairing code and keeps the old entry for review', async () => {
    const { app, registry, phone, consumeBootstrap } = await setup();
    try {
      // "Pair again" removed the bearer from the phone, so nothing proves the
      // two entries are the same phone; same names never merge them.
      const unlock = await app.inject({
        method: 'POST',
        url: '/secret/unlock',
        headers: { 'x-verity-pairing': 'one-time-bootstrap' },
        payload: { password: PASSWORD, deviceLabel: 'iPhone' },
      });
      expect(unlock.statusCode).toBe(200);
      expect(consumeBootstrap).toHaveBeenCalledOnce();
      const devices = await registry.list();
      expect(devices.map(({ label }) => label)).toEqual(['iPhone', 'iPhone']);
      expect(registry.resolveId(phone.token)).toBe(phone.tokenId);
    } finally {
      await app.close();
    }
  });
});

describe('the paired-device list', () => {
  let ctx: TestDb;
  // In-process pglite: fake timers cannot wait out socket I/O to a shared database.
  beforeAll(async () => {
    ctx = await createIsolatedTestDb();
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  it('leaves out expired browser sessions but keeps unused and long-idle devices', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const store = new EventStore(ctx.db);
      const registry = await createAuthTokenRegistry(store, { enabled: true });
      const browser = await registry.mint('Web browser', true);
      const neverUsed = await registry.mint('iPad');
      const idle = await registry.mint('Old phone');
      registry.touch(idle.token);
      await vi.waitFor(async () =>
        expect((await registry.list()).find(({ id }) => id === idle.id)?.lastSeenAt).not.toBeNull(),
      );

      vi.setSystemTime(Date.now() + BROWSER_SESSION_IDLE_MS + 1);
      // Survives a restart too: the list is read from the durable rows.
      const restarted = await createAuthTokenRegistry(store, { enabled: true });
      try {
        const ids = (await restarted.list()).map(({ id }) => id).sort();
        expect(ids).toEqual([neverUsed.id, idle.id].sort());
        expect(restarted.verify(browser.token)).toBe(false);
        expect(restarted.verify(neverUsed.token)).toBe(true);
        expect(restarted.verify(idle.token)).toBe(true);
      } finally {
        restarted.dispose?.();
      }
      registry.dispose?.();
    } finally {
      vi.useRealTimers();
    }
  });
});

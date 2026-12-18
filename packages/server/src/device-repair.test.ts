// End to end through the real server and store: pairing, the first request that
// confirms it, and a re-pair of the same installation replacing its entry. The
// registry and route tests use fakes; this is the path a phone actually takes.
import { generateKeyPairSync, sign } from 'node:crypto';
import type { Conductor } from '@verity/session';
import { InMemoryEventBus } from '@verity/session';
import { EventStore } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_SESSION_COOKIE, createAuthTokenRegistry } from './auth.js';
import { createDevicePairingManager } from './device-pairing.js';
import { enrollmentProofMessage } from './installation-proof.js';
import { buildServer } from './server.js';

const conductor = {} as unknown as Conductor;
const BROWSER = { host: 'localhost:80', origin: 'http://localhost:80' };

describe('pairing a device through the server', () => {
  let ctx: TestDb;
  beforeAll(async () => {
    ctx = await createTestDb();
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => truncateAll(ctx.db));

  async function server() {
    const store = new EventStore(ctx.db);
    const registry = await createAuthTokenRegistry(store, { enabled: true });
    const admin = await registry.mint('iPad');
    const { privateKey } = generateKeyPairSync('ed25519');
    const pairing = createDevicePairingManager({
      privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
      pairingCode: 'abcdefghijklmnopqrstuvwxyz_0123456789',
      expiresAt: '2099-01-01T00:00:00.000Z',
      loadConsumedCodeHash: () => [],
      storeConsumedCodeHash: () => true,
    });
    const app = buildServer({
      eventStore: store,
      bus: new InMemoryEventBus(),
      conductor,
      authRegistry: registry,
      devicePairing: pairing,
    });
    const installation = generateKeyPairSync('ed25519');
    const publicKey = installation.publicKey.export({ format: 'jwk' }).x!;
    const invite = async (): Promise<string> =>
      (
        await app.inject({
          method: 'POST',
          url: '/devices/pairing-invitations',
          headers: { authorization: `Bearer ${admin.token}` },
        })
      ).json<{ code: string }>().code;
    const enroll = async (enrollmentId: string, browser = false) => {
      const code = await invite();
      const message = enrollmentProofMessage({
        serverId: pairing.identity().serverId,
        enrollmentId,
        code,
        browser,
      });
      return await app.inject({
        method: 'POST',
        url: browser ? '/pair/enroll/browser' : '/pair/enroll',
        headers: browser ? BROWSER : {},
        payload: {
          code,
          enrollmentId,
          installation: {
            publicKey,
            signature: sign(null, Buffer.from(message), installation.privateKey).toString(
              'base64url',
            ),
          },
        },
      });
    };
    const row = async (id: string) =>
      (await store.listAuthTokens()).find((candidate) => candidate.id === id);
    return { app, store, enroll, row };
  }

  it('confirms an app pairing on its first request and replaces it on a re-pair', async () => {
    const { app, enroll, row } = await server();
    const first = (await enroll('first_attempt_abcdefghijklmnopqrstuvwxyz')).json<{
      token: string;
      tokenId: string;
    }>();
    expect((await row(first.tokenId))?.pendingUntil).not.toBeNull();
    // The app's first request after pairing is an ordinary authenticated read.
    const firstRead = await app.inject({
      url: '/devices',
      headers: { authorization: `Bearer ${first.token}` },
    });
    expect(firstRead.statusCode).toBe(200);
    await vi.waitFor(async () => expect((await row(first.tokenId))?.pendingUntil).toBeNull());

    const second = (await enroll('second_attempt_abcdefghijklmnopqrstuvwxyz')).json<{
      token: string;
      tokenId: string;
    }>();
    // Not used yet: the working access stays.
    expect(
      (await app.inject({ url: '/devices', headers: { authorization: `Bearer ${first.token}` } }))
        .statusCode,
    ).toBe(200);
    const listed = await app.inject({
      url: '/devices',
      headers: { authorization: `Bearer ${second.token}` },
    });
    expect(listed.statusCode).toBe(200);
    await vi.waitFor(async () => expect(await row(first.tokenId)).toBeUndefined());
    expect(
      (await app.inject({ url: '/devices', headers: { authorization: `Bearer ${first.token}` } }))
        .statusCode,
    ).toBe(401);
    const devices = (
      await app.inject({ url: '/devices', headers: { authorization: `Bearer ${second.token}` } })
    ).json<{ devices: Array<{ id: string; pendingUntil: number | null }> }>().devices;
    expect(devices.map((device) => device.id)).not.toContain(first.tokenId);
    expect(devices.find((device) => device.id === second.tokenId)?.pendingUntil).toBeNull();
    await app.close();
  });

  it('confirms a browser pairing on the session check that follows it', async () => {
    const { app, enroll, row } = await server();
    const enrolled = await enroll('browser_attempt_abcdefghijklmnopqrstuvwxyz', true);
    expect(enrolled.statusCode).toBe(200);
    const { tokenId } = enrolled.json<{ tokenId: string }>();
    const cookie = String(enrolled.headers['set-cookie']).split(';')[0]!;
    expect(cookie.startsWith(`${BROWSER_SESSION_COOKIE}=`)).toBe(true);
    expect((await row(tokenId))?.pendingUntil).not.toBeNull();
    // The browser's next request after pairing is /auth/session (browserSession.ts).
    expect((await app.inject({ url: '/auth/session', headers: { cookie } })).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await row(tokenId))?.pendingUntil).toBeNull());
    await app.close();
  });
});

import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { createAuthTokenRegistry, type AuthTokenStore } from './auth.js';
import type { DevicePairingManager } from './device-pairing.js';
import {
  bindingProofMessage,
  enrollmentProofMessage,
  verifyInstallationProof,
  type InstallationProof,
} from './installation-proof.js';
import { registerPairingRoutes } from './pairing-routes.js';

const SERVER_ID = 'srv_test';
const CODE = 'c'.repeat(43);

function installation(): {
  prove: (message: string) => InstallationProof;
  privateKey: KeyObject;
} {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const x = publicKey.export({ format: 'jwk' }).x!;
  return {
    privateKey,
    prove: (message) => ({
      publicKey: x,
      signature: sign(null, Buffer.from(message), privateKey).toString('base64url'),
    }),
  };
}

type Row = Awaited<ReturnType<AuthTokenStore['listAuthTokens']>>[number];

function memoryStore(): AuthTokenStore & { rows: Row[] } {
  const rows: Row[] = [];
  const replace = (row: Row): string[] => {
    const replaced = rows.filter(
      (other) =>
        other !== row &&
        row.installationKey != null &&
        other.installationKey === row.installationKey &&
        other.userId === row.userId &&
        other.pendingUntil == null,
    );
    for (const old of replaced) rows.splice(rows.indexOf(old), 1);
    return replaced.map((old) => old.id);
  };
  return {
    rows,
    listAuthTokens: async () => rows,
    insertAuthToken: async (record) => {
      rows.push({ ...record, userId: 'admin' });
      return 'admin';
    },
    deleteAuthToken: async (id) => {
      const index = rows.findIndex((row) => row.id === id);
      if (index >= 0) rows.splice(index, 1);
      return index >= 0;
    },
    renameAuthToken: async () => true,
    touchAuthToken: async () => undefined,
    // Mirrors the store: same person, same key, confirmed entries only, never a
    // lapsed pairing; binding a confirmed entry replaces the same way.
    confirmAuthToken: async (id) => {
      const row = rows.find((candidate) => candidate.id === id);
      if (row === undefined) return { confirmed: false, reason: 'missing' };
      if (row.pendingUntil == null) return { confirmed: false, reason: 'already-confirmed' };
      if (row.pendingUntil <= Date.now()) return { confirmed: false, reason: 'expired' };
      const replacedIds = replace(row);
      row.pendingUntil = null;
      return { confirmed: true, replacedIds };
    },
    setAuthTokenInstallationKey: async (id, key) => {
      const row = rows.find((candidate) => candidate.id === id);
      if (row === undefined || row.installationKey != null)
        return { bound: false, replacedIds: [] };
      row.installationKey = key;
      return { bound: true, replacedIds: row.pendingUntil == null ? replace(row) : [] };
    },
    deleteLapsedPendingAuthTokens: async () => [],
  };
}

async function harness() {
  const store = memoryStore();
  const registry = await createAuthTokenRegistry(store, { enabled: true });
  const claimInvitation = vi.fn(() => ({ release: () => undefined }));
  const pairing = {
    identity: () => ({ serverId: SERVER_ID, identityKey: 'identity' }),
    claimInvitation,
    enrollmentCredential: (_code: string, enrollmentId: string) => ({
      token: `token-${enrollmentId}`,
      id: `id-${enrollmentId.slice(0, 8)}`,
    }),
  } as unknown as DevicePairingManager;
  const app = Fastify();
  registerPairingRoutes(app, { devicePairing: pairing, authRegistry: registry });
  const enroll = (enrollmentId: string, proof?: InstallationProof, browser = false) =>
    app.inject({
      method: 'POST',
      url: browser ? '/pair/enroll/browser' : '/pair/enroll',
      headers: browser ? { origin: 'http://localhost:80', host: 'localhost:80' } : {},
      payload: { code: CODE, enrollmentId, ...(proof ? { installation: proof } : {}) },
    });
  return { app, store, registry, claimInvitation, enroll };
}

const enrollMessage = (enrollmentId: string, browser = false) =>
  enrollmentProofMessage({ serverId: SERVER_ID, enrollmentId, code: CODE, browser });

describe('installation proofs', () => {
  it('verifies the vector the app produces', () => {
    // Pinned in packages/mobile/src/installation-proof.test.ts, where the app's
    // signer must reproduce it; a drift on either side breaks every re-pair.
    const message = enrollmentProofMessage({
      serverId: 'srv_vector',
      enrollmentId: 'e'.repeat(32),
      code: 'c'.repeat(43),
      browser: false,
    });
    expect(message).toBe(
      'verity-installation-proof-v1\nenroll-app\nsrv_vector\neeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee\nDEnYkjBpb_PAMcpaEopOEh41ib-HLBf6BEh-0MwkXSE',
    );
    expect(
      verifyInstallationProof(
        {
          publicKey: '6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw',
          signature:
            'GWnGHCEGxMEplL9UaqLJcFBrRcX5E-LTxYJTDzCwa8GSvW4nkrs0GvFOnjF1KfLKvvI3IwPy7X8gd9LJZkRDBQ',
        },
        message,
      ),
    ).toBe(true);
  });

  it('signs over the server, the attempt and the one-time code, never the code itself', () => {
    const message = enrollMessage('e'.repeat(32));
    expect(message.split('\n')).toEqual([
      'verity-installation-proof-v1',
      'enroll-app',
      SERVER_ID,
      'e'.repeat(32),
      // SHA-256 of the code, base64url: the raw invitation code never enters a signature.
      expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
    ]);
    expect(message).not.toContain(CODE);
    expect(enrollMessage('e'.repeat(32), true)).not.toBe(message);
  });

  it('accepts only a signature by the presented key over exactly this message', () => {
    const device = installation();
    const message = enrollMessage('e'.repeat(32));
    const proof = device.prove(message);
    expect(verifyInstallationProof(proof, message)).toBe(true);
    expect(verifyInstallationProof(proof, enrollMessage('f'.repeat(32)))).toBe(false);
    expect(
      verifyInstallationProof(
        { ...proof, publicKey: installation().prove('x').publicKey },
        message,
      ),
    ).toBe(false);
    expect(verifyInstallationProof({ ...proof, publicKey: 'A'.repeat(43) }, message)).toBe(false);
  });

  it('replaces the earlier entry of a re-paired installation once the new one is used', async () => {
    const { app, store, registry, enroll } = await harness();
    const device = installation();
    const first = 'a'.repeat(32);
    const firstReply = await enroll(first, device.prove(enrollMessage(first)));
    expect(firstReply.statusCode).toBe(200);
    registry.touch(firstReply.json<{ token: string }>().token);
    await vi.waitFor(() => expect(store.rows[0]?.pendingUntil).toBeNull());

    const second = 'b'.repeat(32);
    const secondReply = await enroll(second, device.prove(enrollMessage(second)));
    expect(store.rows.map((row) => row.id)).toEqual(['id-aaaaaaaa', 'id-bbbbbbbb']);
    registry.touch(secondReply.json<{ token: string }>().token);
    await vi.waitFor(() => expect(store.rows.map((row) => row.id)).toEqual(['id-bbbbbbbb']));
    expect(registry.verify(firstReply.json<{ token: string }>().token)).toBe(false);
    await app.close();
  });

  it('pairs without the key when its proof does not verify, replacing nothing', async () => {
    const { app, store, registry, enroll } = await harness();
    const device = installation();
    const first = 'a'.repeat(32);
    const original = await enroll(first, device.prove(enrollMessage(first)));
    registry.touch(original.json<{ token: string }>().token);
    await vi.waitFor(() => expect(store.rows[0]?.pendingUntil).toBeNull());

    // The real public key, but signed for another attempt, and an app proof
    // replayed on the browser route: neither proves anything, so the pairings
    // stand as entries of their own and the original keeps working.
    const forged = 'b'.repeat(32);
    const forgedReply = await enroll(forged, device.prove(enrollMessage('z'.repeat(32))));
    const replayed = 'c'.repeat(32);
    const replayedReply = await enroll(replayed, device.prove(enrollMessage(replayed)), true);
    expect([forgedReply.statusCode, replayedReply.statusCode]).toEqual([200, 200]);
    registry.touch(forgedReply.json<{ token: string }>().token);
    await vi.waitFor(() =>
      expect(store.rows.find((row) => row.id === 'id-bbbbbbbb')?.pendingUntil).toBeNull(),
    );
    expect(store.rows.map((row) => [row.id, row.installationKey])).toEqual([
      ['id-aaaaaaaa', device.prove('x').publicKey],
      ['id-bbbbbbbb', null],
      ['id-cccccccc', null],
    ]);
    expect(registry.verify(original.json<{ token: string }>().token)).toBe(true);
    await app.close();
  });

  it('binds a key to the calling device once, proven over its own id', async () => {
    const { app, registry, store } = await harness();
    const minted = await registry.mint('iPhone');
    const other = await registry.mint('iPad');
    const device = installation();
    const bind = (proof: InstallationProof, token?: string) =>
      app.inject({
        method: 'POST',
        url: '/devices/current/installation-key',
        headers: token ? { authorization: `Bearer ${token}` } : {},
        payload: proof,
      });
    const own = device.prove(bindingProofMessage({ serverId: SERVER_ID, deviceId: minted.id }));
    expect((await bind(own)).statusCode).toBe(401);
    // A proof made out to another device's id is not this device's.
    expect(
      (
        await bind(
          device.prove(bindingProofMessage({ serverId: SERVER_ID, deviceId: other.id })),
          minted.token,
        )
      ).statusCode,
    ).toBe(400);
    expect((await bind(own, minted.token)).statusCode).toBe(204);
    expect(store.rows.find((row) => row.id === minted.id)?.installationKey).toBe(own.publicKey);
    const replacement = installation().prove(
      bindingProofMessage({ serverId: SERVER_ID, deviceId: minted.id }),
    );
    expect((await bind(replacement, minted.token)).statusCode).toBe(409);
    expect(store.rows.find((row) => row.id === minted.id)?.installationKey).toBe(own.publicKey);
    await app.close();
  });

  it('answers a server without pairing so that the app asks again later', async () => {
    // 409 means "a key is already bound" and the app stops asking for good; a
    // server that merely lacks pairing must not end up with that answer.
    const registry = await createAuthTokenRegistry(memoryStore(), { enabled: true });
    const minted = await registry.mint('iPhone');
    const app = Fastify();
    registerPairingRoutes(app, { authRegistry: registry });
    const reply = await app.inject({
      method: 'POST',
      url: '/devices/current/installation-key',
      headers: { authorization: `Bearer ${minted.token}` },
      payload: installation().prove(
        bindingProofMessage({ serverId: SERVER_ID, deviceId: minted.id }),
      ),
    });
    expect(reply.statusCode).toBe(404);
    await app.close();
  });

  it('replaces the twin of an entry whose pairing proof was dropped once it binds', async () => {
    const { app, store, registry, enroll } = await harness();
    const device = installation();
    const first = 'a'.repeat(32);
    const original = await enroll(first, device.prove(enrollMessage(first)));
    registry.touch(original.json<{ token: string }>().token);
    await vi.waitFor(() => expect(store.rows[0]?.pendingUntil).toBeNull());
    const second = 'b'.repeat(32);
    const twin = (await enroll(second, device.prove(enrollMessage('z'.repeat(32))))).json<{
      token: string;
      tokenId: string;
    }>();
    registry.touch(twin.token);
    await vi.waitFor(() => expect(store.rows[1]?.pendingUntil).toBeNull());

    const bound = await app.inject({
      method: 'POST',
      url: '/devices/current/installation-key',
      headers: { authorization: `Bearer ${twin.token}` },
      payload: device.prove(bindingProofMessage({ serverId: SERVER_ID, deviceId: twin.tokenId })),
    });
    expect(bound.statusCode).toBe(204);
    expect(store.rows.map((row) => row.id)).toEqual([twin.tokenId]);
    expect(registry.verify(original.json<{ token: string }>().token)).toBe(false);
    await app.close();
  });
});

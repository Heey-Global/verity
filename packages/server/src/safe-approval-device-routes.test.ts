import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deviceApprovalSigningText, type DeviceApprovalStatement } from '@verity/secret-contracts';
import { startSecretHttpServer } from '@verity/vault';
import { createSafeKeyring } from '@verity/vault/testing';
import Fastify from 'fastify';
import { expect, it } from 'vitest';

import { pairedRoutePolicy } from './paired-route-policy.js';
import {
  createSafeApprovalDeviceClient,
  installSafeApprovalDeviceRoutes,
} from './safe-approval-device-routes.js';

function hash(value: Uint8Array) {
  return createHash('sha256').update(value).digest('hex');
}

function signer(personId: string, safe: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const point = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(point.x!, 'base64url'),
    Buffer.from(point.y!, 'base64url'),
  ]);
  const device = {
    keyId: hash(raw),
    publicKey: raw.toString('base64url'),
    personId,
    label: personId,
  };
  const common = {
    v: 1 as const,
    safe,
    deviceKeyId: device.keyId,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 120_000).toISOString(),
  };
  type Fields =
    | Omit<
        Extract<DeviceApprovalStatement, { kind: 'device-enroll' }>,
        keyof typeof common | 'approvalId'
      >
    | Omit<
        Extract<DeviceApprovalStatement, { kind: 'device-add' }>,
        keyof typeof common | 'approvalId'
      >
    | Omit<
        Extract<DeviceApprovalStatement, { kind: 'device-remove' }>,
        keyof typeof common | 'approvalId'
      >;
  const approve = (fields: Fields) => {
    const statement = { ...common, ...fields, approvalId: randomBytes(16).toString('base64url') };
    const signature = sign('sha256', Buffer.from(deviceApprovalSigningText(statement)), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    return { statement, signature };
  };
  return { device, approve, enrollment: () => approve({ kind: 'device-enroll', device }) };
}

it('binds registry mutations to the paired account and leaves signature enforcement to the Safe', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vdev-api-'));
  const socketPath = join(root, 'safe.sock');
  const keyring = createSafeKeyring(randomBytes(32));
  const safe = hash(Buffer.from(keyring.importKey.publicKey, 'base64'));
  const server = await startSecretHttpServer({
    socketPath,
    keyring,
    approvalStatePath: join(root, 'approvals.json'),
  });
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', (request, _reply, done) => {
    const user = request.headers['x-test-user'];
    request.localUserId = typeof user === 'string' ? user : null;
    done();
  });
  const registry = createSafeApprovalDeviceClient(socketPath);
  installSafeApprovalDeviceRoutes(app, registry);
  const url = '/safe/approval-devices';
  const post = (personId: string, payload: object, path = url) =>
    app.inject({ method: 'POST', url: path, headers: { 'x-test-user': personId }, payload });

  try {
    expect(pairedRoutePolicy('GET', url)).toEqual({ kind: 'active_user' });
    expect(pairedRoutePolicy('POST', url)).toEqual({ kind: 'active_user' });
    expect(pairedRoutePolicy('POST', `${url}/remove`)).toEqual({ kind: 'active_user' });

    const anna = signer('anna', safe);
    const ben = signer('ben', safe);
    const unauthenticated = await app.inject({
      method: 'POST',
      url,
      payload: { enrollment: anna.enrollment() },
    });
    expect(unauthenticated.statusCode).toBe(401);
    const denied = await post('ben', { enrollment: anna.enrollment() });
    expect(denied.statusCode).toBe(403);
    const first = await post('anna', { enrollment: anna.enrollment() });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({
      device: { personId: 'anna', addedBy: { kind: 'first-use' } },
    });

    const second = { enrollment: ben.enrollment() };
    expect((await post('ben', second)).json()).toMatchObject({ reason: 'approval-required' });
    expect(
      (
        await post('ben', {
          ...second,
          approval: anna.approve({ kind: 'device-add', device: ben.device }),
        })
      ).statusCode,
    ).toBe(201);
    const listing = await app.inject({ url, headers: { 'x-test-user': 'ben' } });
    expect(listing.headers['cache-control']).toBe('no-store');
    expect(listing.json()).toMatchObject({ personId: 'ben', devices: [anna.device, ben.device] });

    const beforeRollover = await registry.list();
    expect(beforeRollover).not.toHaveProperty('securityAlerts');
    const [firstUse, addition] = beforeRollover.log;
    expect(firstUse?.event).toBe('first-use');
    expect(addition?.event).toBe('added');
    const registryPath = join(root, 'approvals.json');
    const fixture = JSON.parse(await readFile(registryPath, 'utf8')) as {
      log: { since: string; total: number; entries: typeof beforeRollover.log };
    };
    fixture.log.total = 256;
    fixture.log.entries = [firstUse!, ...Array<NonNullable<typeof addition>>(255).fill(addition!)];
    await writeFile(registryPath, JSON.stringify(fixture));

    const removeBen = {
      approval: anna.approve({ kind: 'device-remove', removedKeyId: ben.device.keyId }),
    };
    expect((await post('ben', removeBen, `${url}/remove`)).statusCode).toBe(403);
    expect((await post('anna', removeBen, `${url}/remove`)).json()).toEqual({
      removedKeyId: ben.device.keyId,
    });
    const afterRollover = await registry.list();
    expect(afterRollover.log).not.toContainEqual(firstUse);
    expect(afterRollover).not.toHaveProperty('securityAlerts');
    expect((await registry.listForAlerts()).securityAlerts).toContainEqual(firstUse);
    const removeLast = {
      approval: anna.approve({ kind: 'device-remove', removedKeyId: anna.device.keyId }),
    };
    expect((await post('anna', removeLast, `${url}/remove`)).json()).toMatchObject({
      reason: 'last-device',
    });
  } finally {
    await app.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

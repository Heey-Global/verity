import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  SAFE_SECRET_VALUE_MAX_BYTES,
  deviceApprovalRequestPreimage,
  deviceApprovalSigningText,
  type DeviceApprovalStatement,
} from '@verity/secret-contracts';
import { expect, it } from 'vitest';

import { safeApprovalFingerprint } from './safe-approval-devices.js';
import { createSafeKeyring } from './safe-keyring.js';
import {
  accessSafeSecretProtection,
  enrollSafeApprovalDevice,
  releaseSafeDevServerSecrets,
  renewSecretPlaceholder,
  startSecretHttpServer,
} from './secret-http-service.js';
import { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';
import { sealedValueFingerprint, sha256 } from './secret-safe-protection.js';

it('binds a dev-server release to the signed start and caps placeholder renewal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vdev-safe-'));
  const socketPath = join(root, 'safe.sock');
  const keyring = createSafeKeyring(randomBytes(32));
  const projectId = 'shop';
  const peerFingerprint = '1'.repeat(64);
  const registry = new SecretPlaceholderRegistry();
  const server = await startSecretHttpServer({
    socketPath,
    keyring,
    releaseLogPath: join(root, 'releases.json'),
    approvalStatePath: join(root, 'approvals.json'),
    placeholders: () => registry,
    placeholderPeerProject: (peer) => (peer === peerFingerprint ? projectId : undefined),
  });
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const raw = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x ?? '', 'base64url'),
      Buffer.from(jwk.y ?? '', 'base64url'),
    ]);
    const device = {
      keyId: createHash('sha256').update(raw).digest('hex'),
      publicKey: raw.toString('base64url'),
      label: 'iPhone',
      personId: 'person',
    };
    type Fields =
      | Omit<
          Extract<DeviceApprovalStatement, { kind: 'device-enroll' }>,
          keyof typeof common | 'approvalId'
        >
      | Omit<
          Extract<DeviceApprovalStatement, { kind: 'protection' }>,
          keyof typeof common | 'approvalId'
        >
      | Omit<
          Extract<DeviceApprovalStatement, { kind: 'dev-server' }>,
          keyof typeof common | 'approvalId'
        >;
    const common = {
      v: 1 as const,
      safe: safeApprovalFingerprint(keyring.importKey.publicKey),
      deviceKeyId: device.keyId,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    };
    const approve = (fields: Fields, approvalId = randomBytes(16).toString('base64url')) => {
      const statement = { ...common, ...fields, approvalId };
      return {
        statement,
        signature: sign('sha256', Buffer.from(deviceApprovalSigningText(statement)), {
          key: privateKey,
          dsaEncoding: 'ieee-p1363',
        }).toString('base64url'),
      };
    };
    await enrollSafeApprovalDevice({
      socketPath,
      enrollment: { enrollment: approve({ kind: 'device-enroll', device }) },
    });
    const owner = { kind: 'project', projectId } as const;
    const ownerKey = keyring.createOwnerKey(owner);
    const identity = { id: 'secret', projectId, name: 'API_TOKEN', owner, version: 1 };
    const secret = {
      ...identity,
      ...keyring.sealValue(Buffer.from('test-value'), identity, ownerKey),
    };
    const current = { storage: 'builtin', secret, ownerKey } as const;
    const valueSha256 = sealedValueFingerprint(secret);
    const activated = await accessSafeSecretProtection({
      socketPath,
      projectId,
      secretId: secret.id,
      current,
      approval: approve({
        kind: 'protection',
        projectId,
        secretId: secret.id,
        protection: 'device',
        current: { version: 1, valueSha256 },
      }),
    });
    const plainIdentity = { ...identity, id: 'plain-secret', name: 'LARGE_TOKEN' };
    const largeValue = Buffer.alloc(SAFE_SECRET_VALUE_MAX_BYTES, 97);
    const plainSecret = {
      ...plainIdentity,
      ...keyring.sealValue(largeValue, plainIdentity, ownerKey),
    };
    const plainFingerprint = sealedValueFingerprint(plainSecret);
    const plainBindings = Array.from({ length: 15 }, (_, index) => ({
      secretAlias: plainSecret.name,
      env: `TOKEN_${index}`,
      delivery: 'plaintext' as const,
    }));
    const destinations = ['api.example.com'];
    const request = {
      serverId: 'shop-preview',
      command: 'npm run dev',
      workdir: 'apps/shop',
      secretBindings: [
        { secretAlias: secret.name, env: 'TOKEN', delivery: 'placeholder' as const, destinations },
        ...plainBindings,
      ],
    };
    const signedStart = {
      kind: 'dev-server' as const,
      projectId,
      requestSha256: sha256(deviceApprovalRequestPreimage('dev-server', request)),
      secrets: [
        {
          alias: secret.name,
          env: 'TOKEN',
          ownerProjectId: projectId,
          secretId: secret.id,
          valueSha256,
          version: 1,
          delivery: 'placeholder' as const,
          destinations,
        },
        ...plainBindings.map(({ env }) => ({
          alias: plainSecret.name,
          env,
          ownerProjectId: projectId,
          secretId: plainSecret.id,
          valueSha256: plainFingerprint,
          version: 1,
          delivery: 'plaintext' as const,
        })),
      ],
    };
    const approval = approve(signedStart);
    const deliveries = [
      {
        delivery: 'placeholder',
        source: { ...current, reference: secret.name },
        placeholder: {
          purpose: 'dev-server',
          projectId,
          peerFingerprint,
          destinations,
          ttlSeconds: 900,
        },
      },
      ...plainBindings.map(() => ({
        delivery: 'plaintext' as const,
        source: { ...current, secret: plainSecret, reference: plainSecret.name },
      })),
    ] satisfies Parameters<typeof releaseSafeDevServerSecrets>[0]['deliveries'];
    const run = (startRequest = request, signed = approval) =>
      releaseSafeDevServerSecrets({
        socketPath,
        projectId,
        request: startRequest,
        approval: signed,
        deliveries,
      });
    await expect(run({ ...request, serverId: 'other-preview' })).rejects.toMatchObject({
      reason: 'malformed',
    });
    await expect(run({ ...request, workdir: '.' })).rejects.toMatchObject({ reason: 'malformed' });
    await expect(
      releaseSafeDevServerSecrets({
        socketPath,
        projectId,
        request,
        approval,
        deliveries: [
          deliveries[0]!,
          ...plainBindings.map(() => ({
            delivery: 'plaintext' as const,
            source: {
              reference: plainSecret.name,
              dopplerProject: 'acme',
              dopplerConfig: 'production',
              secretName: plainSecret.name,
              token: 'test-token',
            },
          })),
        ],
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    const [issued, ...plaintext] = await run();
    expect(plaintext).toHaveLength(15);
    expect(plaintext).toEqual(
      plainBindings.map(() => ({
        delivery: 'plaintext',
        value: largeValue.toString('base64'),
      })),
    );
    expect(issued).toMatchObject({
      delivery: 'placeholder',
      expiresAt: approval.statement.expiresAt,
    });
    if (issued?.delivery !== 'placeholder') throw new Error('expected a placeholder');
    await expect(
      renewSecretPlaceholder({
        socketPath,
        request: { placeholder: issued.placeholder, destinations, ttlSeconds: 900 },
      }),
    ).resolves.toMatchObject({ expiresAt: approval.statement.expiresAt });
    // One approval covers restarts of the same server until its signed end (ADR 0038).
    const [restarted] = await run();
    expect(restarted).toMatchObject({
      delivery: 'placeholder',
      expiresAt: approval.statement.expiresAt,
    });
    // Reuse is bound to the statement first used, not to its ID: a differently signed
    // statement under the same ID would otherwise extend or widen the approval.
    const widened = approve(signedStart, approval.statement.approvalId);
    widened.statement.issuedAt = new Date(Date.now() - 1000).toISOString();
    widened.signature = sign('sha256', Buffer.from(deviceApprovalSigningText(widened.statement)), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    await expect(run(request, widened)).rejects.toMatchObject({ reason: 'replayed' });
    // A new protection activation ends it: the secret was released under another one.
    await accessSafeSecretProtection({
      socketPath,
      projectId,
      secretId: secret.id,
      current,
      approval: approve({
        kind: 'protection',
        projectId,
        secretId: secret.id,
        protection: 'none',
        current: { version: 1, valueSha256 },
        revision: activated.revision,
      }),
    });
    await accessSafeSecretProtection({
      socketPath,
      projectId,
      secretId: secret.id,
      current,
      approval: approve({
        kind: 'protection',
        projectId,
        secretId: secret.id,
        protection: 'device',
        current: { version: 1, valueSha256 },
      }),
    });
    await expect(run()).rejects.toMatchObject({ reason: 'replayed' });
  } finally {
    await server.close();
    registry.close();
    await rm(root, { recursive: true, force: true });
  }
});

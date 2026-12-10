import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import {
  access,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEVICE_APPROVAL_DOMAIN,
  canonicalJson,
  deviceApprovalSigningText,
  deviceApprovalRequestPreimage,
  safeImportBindingText,
  type SafeImportBinding,
  type ApprovalDevice,
  type DeviceApprovalStatement,
  type DeviceSignedApproval,
} from '@verity/secret-contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  SAFE_APPROVAL_LOG_LIMIT,
  SafeApprovalRefusedError,
  SafeApprovalStateDamagedError,
  enrollApprovalDevice,
  readSafeApprovalState,
  removeApprovalDevice,
  listApprovalDevices,
  requestApprovalDeviceReset,
  requireRestoredProtectionState,
  safeApprovalResetPath,
  safeApprovalFingerprint,
  type SafeApprovalRefusal,
} from './safe-approval-devices.js';
import * as approvalStore from './safe-approval-devices.js';
import { publishCanaryAlerts } from './safe-canary-outbox.js';
import { sealForSafe } from './safe-import-test-seal.js';
import { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';
import {
  accessSafeEmergency,
  assertSafeEmergencyCapability,
} from './secret-safe-emergency-client.js';
import { createCliApprovalFence } from './secret-safe-protection.js';
import { createSafeKeyring } from './safe-keyring.js';
import * as releaseLog from './safe-release-log.js';
import {
  accessSafeSecretProtection,
  assertSecretSafeOperation,
  importSafeSecret,
  issueSecretPlaceholder,
  revokeSecretPlaceholder,
  releaseSafeCliSecrets,
  releaseSecretValue,
  renewSecretPlaceholder,
  useSecretHttp,
  type BuiltinSecretSource,
  enrollSafeApprovalDevice,
  listSafeApprovalDevices,
  removeSafeApprovalDevice,
  secretHttpSocketPath,
  startSecretHttpServer,
  SecretSafeOutdatedError,
  type SecretHttpServer,
} from './secret-http-service.js';

const keyring = createSafeKeyring(new Uint8Array(32).fill(1));
const SAFE = safeApprovalFingerprint(keyring.importKey.publicKey);
const NOW = new Date('2026-12-09T14:30:00Z');
const now = (): Date => NOW;

let root: string;
let path: string;
let server: SecretHttpServer | undefined;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vad-'));
  path = join(root, 'safe-approvals.json');
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await rm(root, { recursive: true, force: true });
});

interface TestDevice extends ApprovalDevice {
  privateKey: KeyObject;
}

function device(label = 'iPhone'): TestDevice {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  const raw = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x ?? '', 'base64url'),
    Buffer.from(jwk.y ?? '', 'base64url'),
  ]);
  return {
    keyId: createHash('sha256').update(raw).digest('hex'),
    publicKey: raw.toString('base64url'),
    label,
    personId: 'anna',
    privateKey,
  };
}

const deviceFields = ({ keyId, publicKey, label, personId }: TestDevice): ApprovalDevice => ({
  keyId,
  publicKey,
  label,
  personId,
});

function common(signer: TestDevice, overrides: { issuedAt?: Date; seconds?: number } = {}) {
  const issued = overrides.issuedAt ?? NOW;
  return {
    v: 1 as const,
    safe: SAFE,
    approvalId: randomBytes(16).toString('base64url'),
    deviceKeyId: signer.keyId,
    issuedAt: issued.toISOString(),
    expiresAt: new Date(issued.getTime() + (overrides.seconds ?? 120) * 1000).toISOString(),
  };
}

function signed(signer: TestDevice, statement: DeviceApprovalStatement): DeviceSignedApproval {
  const signature = sign('sha256', Buffer.from(deviceApprovalSigningText(statement), 'utf8'), {
    key: signer.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return { statement, signature };
}

/** Signed over the raw bytes, for statements the contract refuses to encode at all. */
function rawSigned(signer: TestDevice, statement: object): DeviceSignedApproval {
  const signature = sign(
    'sha256',
    Buffer.from(`${DEVICE_APPROVAL_DOMAIN}\n${canonicalJson(statement)}`, 'utf8'),
    { key: signer.privateKey, dsaEncoding: 'ieee-p1363' },
  ).toString('base64url');
  return { statement, signature } as DeviceSignedApproval;
}

const enrollmentOf = (subject: TestDevice, statement: Partial<DeviceApprovalStatement> = {}) =>
  signed(subject, {
    ...common(subject),
    kind: 'device-enroll',
    device: deviceFields(subject),
    ...statement,
  } as DeviceApprovalStatement);

const additionOf = (approver: TestDevice, subject: TestDevice) =>
  signed(approver, { ...common(approver), kind: 'device-add', device: deviceFields(subject) });

const removalOf = (approver: TestDevice, removed: TestDevice) =>
  signed(approver, { ...common(approver), kind: 'device-remove', removedKeyId: removed.keyId });

async function refused(promise: Promise<unknown>, reason: SafeApprovalRefusal): Promise<void> {
  await expect(promise).rejects.toEqual(new SafeApprovalRefusedError(reason));
}

const enroll = (subject: TestDevice, approval?: DeviceSignedApproval) =>
  enrollApprovalDevice({
    path,
    safe: SAFE,
    now,
    enrollment: {
      enrollment: enrollmentOf(subject),
      ...(approval === undefined ? {} : { approval }),
    },
  });

describe('approval device registry (ADR 0038)', () => {
  it('trusts the first device on first use and records it', async () => {
    const first = device();
    // A permissive umask, so the file's own mode is what keeps others out.
    const previous = process.umask(0o022);
    const entry = await enroll(first).finally(() => process.umask(previous));
    expect(entry).toMatchObject({ keyId: first.keyId, addedBy: { kind: 'first-use' } });
    const state = await readSafeApprovalState(path);
    expect(state?.devices.map((d) => d.keyId)).toEqual([first.keyId]);
    expect(state?.log.entries).toEqual([
      { at: NOW.toISOString(), event: 'first-use', keyId: first.keyId },
    ]);
    // The registry decides whose signatures the Safe trusts; nobody else may read it.
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('adds a further device only with a registered device signing for it', async () => {
    const first = device();
    const second = device('iPad');
    await enroll(first);
    // Without the add, a stolen login could enroll its own key after the first device.
    await refused(enroll(second), 'approval-required');
    const entry = await enroll(second, additionOf(first, second));
    expect(entry.addedBy).toEqual({ kind: 'device', keyId: first.keyId });
    const state = await readSafeApprovalState(path);
    expect(state?.log.entries.at(-1)).toEqual({
      at: NOW.toISOString(),
      event: 'added',
      keyId: second.keyId,
      by: first.keyId,
    });
  });

  it('refuses to register a key twice', async () => {
    // A second entry would survive a removal by key ID and keep the key trusted.
    const first = device();
    await enroll(first);
    await refused(enroll(first), 'already-registered');
  });

  it('refuses an add signed by a key outside the registry', async () => {
    const first = device();
    const stranger = device();
    const second = device();
    await enroll(first);
    await refused(enroll(second, additionOf(stranger, second)), 'unknown-device');
    // Claiming a registered key ID does not help without its private key.
    const forged = signed(stranger, {
      ...common(first),
      kind: 'device-add',
      device: deviceFields(second),
    });
    await refused(enroll(second, forged), 'bad-signature');
  });

  it('binds the add to the enrolling device and accepts no other statement', async () => {
    // The Server relays both halves: it must not pair a person's add for one device with
    // an enrollment of its own key, or pass off another signed statement as the add.
    const first = device();
    const meant = device();
    const own = device();
    await enroll(first);
    const enrollAs = (subject: TestDevice, approval: DeviceSignedApproval) =>
      enrollApprovalDevice({
        path,
        safe: SAFE,
        now,
        enrollment: { enrollment: enrollmentOf(subject), approval },
      });
    await refused(enrollAs(own, additionOf(first, meant)), 'malformed');
    await refused(enrollAs(own, removalOf(first, first)), 'malformed');
    // The person and label the approving device signed for are what the registry keeps.
    const relabelled = signed(first, {
      ...common(first),
      kind: 'device-add',
      device: { ...deviceFields(own), personId: 'mallory' },
    });
    await refused(enrollAs(own, relabelled), 'malformed');
    expect((await readSafeApprovalState(path))?.devices).toHaveLength(1);
  });

  it('refuses an enrollment signed under another key ID than the device it names', async () => {
    const first = device();
    const other = device();
    const statement = {
      ...common(other),
      kind: 'device-enroll' as const,
      device: deviceFields(first),
    };
    await expect(
      enrollApprovalDevice({
        path,
        safe: SAFE,
        now,
        enrollment: { enrollment: rawSigned(first, statement) },
      }),
    ).rejects.toEqual(new SafeApprovalRefusedError('malformed'));
    expect(await readSafeApprovalState(path)).toBeUndefined();
  });

  it('refuses an add on an empty registry instead of trusting the key on first use', async () => {
    const first = device();
    const second = device();
    await refused(enroll(second, additionOf(first, second)), 'unknown-device');
    expect(await readSafeApprovalState(path)).toBeUndefined();
  });

  it('requires the enrollment to be signed by the key it registers', async () => {
    const first = device();
    const other = device();
    // Signed by another key: no proof that anyone holds the registered one.
    const foreign = signed(other, {
      ...common(first),
      kind: 'device-enroll',
      device: deviceFields(first),
    });
    await refused(
      enrollApprovalDevice({ path, safe: SAFE, now, enrollment: { enrollment: foreign } }),
      'bad-signature',
    );
    // A key ID that does not name the key would let one key appear under another's ID.
    const mislabelled = { ...deviceFields(first), keyId: other.keyId };
    const statement = {
      ...common(other),
      kind: 'device-enroll' as const,
      device: { ...mislabelled, publicKey: first.publicKey },
    };
    await refused(
      enrollApprovalDevice({
        path,
        safe: SAFE,
        now,
        enrollment: { enrollment: signed(first, statement) },
      }),
      'bad-key',
    );
  });

  it('refuses a key that is not a point on the curve', async () => {
    const first = device();
    const raw = Buffer.from(first.publicKey, 'base64url');
    raw.fill(7, 1);
    const publicKey = raw.toString('base64url');
    const keyId = createHash('sha256').update(raw).digest('hex');
    const statement = {
      ...common(first),
      deviceKeyId: keyId,
      kind: 'device-enroll' as const,
      device: { ...deviceFields(first), keyId, publicKey },
    };
    await refused(
      enrollApprovalDevice({
        path,
        safe: SAFE,
        now,
        enrollment: { enrollment: signed(first, statement) },
      }),
      'bad-key',
    );
  });

  it('uses an enrollment once, also after a host reset', async () => {
    // The reset clears devices, not consumed IDs: a relayed old enrollment stays spent.
    const first = device();
    const enrollment = enrollmentOf(first);
    await enrollApprovalDevice({ path, safe: SAFE, now, enrollment: { enrollment } });
    await requestApprovalDeviceReset({ path });
    await refused(
      enrollApprovalDevice({ path, safe: SAFE, now, enrollment: { enrollment } }),
      'replayed',
    );
  });

  it('checks the Safe and the time window', async () => {
    const first = device();
    const other = (statement: Partial<DeviceApprovalStatement>) =>
      enrollApprovalDevice({
        path,
        safe: SAFE,
        now,
        enrollment: { enrollment: enrollmentOf(first, statement) },
      });
    await refused(other({ safe: 'e'.repeat(64) }), 'wrong-safe');
    // Within the clock tolerance an early statement counts; beyond it, it does not.
    await refused(
      other({ ...common(first, { issuedAt: new Date(NOW.getTime() + 61_000) }) }),
      'not-yet-valid',
    );
    // Exactly at its end a statement is over: the tolerance never extends `expiresAt`.
    await refused(
      other({ ...common(first, { issuedAt: new Date(NOW.getTime() - 120_000) }) }),
      'expired',
    );
    await other({ ...common(first, { issuedAt: new Date(NOW.getTime() + 60_000) }) });
  });

  it('uses each approval once, also after the device it removed comes back', async () => {
    const first = device();
    const second = device();
    await enroll(first);
    await enroll(second, additionOf(first, second));
    const removal = removalOf(first, second);
    await removeApprovalDevice({ path, safe: SAFE, now, approval: removal });
    await enroll(second, additionOf(first, second));
    await refused(removeApprovalDevice({ path, safe: SAFE, now, approval: removal }), 'replayed');
    expect((await readSafeApprovalState(path))?.devices).toHaveLength(2);
  });

  it('removes a device by a signed removal but never the last one', async () => {
    const first = device();
    const second = device();
    await enroll(first);
    await enroll(second, additionOf(first, second));
    // A device can remove itself while another remains.
    await removeApprovalDevice({ path, safe: SAFE, now, approval: removalOf(second, second) });
    // Removing the last device would reopen trust on first use without the host.
    await refused(
      removeApprovalDevice({ path, safe: SAFE, now, approval: removalOf(first, first) }),
      'last-device',
    );
    await refused(
      removeApprovalDevice({ path, safe: SAFE, now, approval: removalOf(first, second) }),
      'not-registered',
    );
    expect((await readSafeApprovalState(path))?.devices.map((d) => d.keyId)).toEqual([first.keyId]);
  });

  it('caps the registry', async () => {
    const first = device();
    await enroll(first);
    for (let index = 1; index < 32; index++) {
      const next = device();
      await enroll(next, additionOf(first, next));
    }
    const extra = device();
    await refused(enroll(extra, additionOf(first, extra)), 'registry-full');
  });

  it('lets only one of two concurrent first enrollments be trusted on first use', async () => {
    const results = await Promise.allSettled([enroll(device()), enroll(device())]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await readSafeApprovalState(path))?.devices).toHaveLength(1);
  });

  it('starts over on a damaged file only when the host asks for it', async () => {
    await writeFile(path, '{"format":1', { mode: 0o600 });
    await expect(enroll(device())).rejects.toBeInstanceOf(SafeApprovalStateDamagedError);
    // Without this, the documented way out after a damaged file would do nothing.
    await requestApprovalDeviceReset({ path });
    expect((await enroll(device())).addedBy).toEqual({ kind: 'first-use' });
    const kept = (await readdir(root)).filter((name) => name.includes('.damaged-'));
    expect(kept).toHaveLength(1);
    expect(await readFile(join(root, kept[0] ?? ''), 'utf8')).toBe('{"format":1');
  });

  it('refuses a statement valid for longer than its kind allows', async () => {
    // A far-future expiry would keep its ID in the consumed record until it filled up.
    const first = device();
    await expect(
      enrollApprovalDevice({
        path,
        safe: SAFE,
        now,
        enrollment: {
          enrollment: rawSigned(first, {
            ...common(first, { seconds: 301 }),
            kind: 'device-enroll',
            device: deviceFields(first),
          }),
        },
      }),
    ).rejects.toEqual(new SafeApprovalRefusedError('malformed'));
    expect(await readSafeApprovalState(path)).toBeUndefined();
  });

  it('refuses everything on a damaged file instead of starting over', async () => {
    // Starting over empty would hand the next caller trust on first use.
    await writeFile(path, '{"format":1,"devices":[]', { mode: 0o600 });
    await expect(enroll(device())).rejects.toBeInstanceOf(SafeApprovalStateDamagedError);
    expect(await readFile(path, 'utf8')).toBe('{"format":1,"devices":[]');
  });

  it('refuses a log whose count was lowered by hand', async () => {
    // A lowered count would hide how many changes a flood pushed out of the kept entries.
    const first = device();
    await enroll(first);
    const state = JSON.parse(await readFile(path, 'utf8')) as { log: { total: number } };
    state.log.total = 0;
    await writeFile(path, JSON.stringify(state));
    await expect(readSafeApprovalState(path)).rejects.toBeInstanceOf(SafeApprovalStateDamagedError);
  });

  it('clears the registry on the host only through the gateway, and logs it', async () => {
    const first = device();
    await enroll(first);
    expect(await requestApprovalDeviceReset({ path })).toBe(true);
    expect(await requestApprovalDeviceReset({ path })).toBe(false);
    // The host command writes no registry of its own, so it cannot race the gateway's
    // writes; the registry is untouched until the gateway applies the marker.
    expect((await readSafeApprovalState(path))?.devices).toHaveLength(1);
    const next = await enroll(device());
    expect(next.addedBy).toEqual({ kind: 'first-use' });
    const events = (await readSafeApprovalState(path))?.log.entries.map((entry) => entry.event);
    expect(events).toEqual(['first-use', 'reset', 'first-use']);
    await expect(access(safeApprovalResetPath(path))).rejects.toThrow();
  });

  it('applies a pending reset before listing, and before a removal', async () => {
    const first = device();
    const second = device();
    await enroll(first);
    await enroll(second, additionOf(first, second));
    await requestApprovalDeviceReset({ path });
    // A removal signed by a device the host just reset must not count.
    await refused(
      removeApprovalDevice({ path, safe: SAFE, now, approval: removalOf(first, second) }),
      'unknown-device',
    );
    await requestApprovalDeviceReset({ path });
    expect((await listApprovalDevices({ path, now })).devices).toEqual([]);
  });

  it('keeps the newest log entries and counts every event', async () => {
    const first = device();
    await enroll(first);
    for (let index = 0; index < SAFE_APPROVAL_LOG_LIMIT; index++) {
      await requestApprovalDeviceReset({ path });
      await listApprovalDevices({ path, now });
    }
    const state = await readSafeApprovalState(path);
    expect(state?.log.entries).toHaveLength(SAFE_APPROVAL_LOG_LIMIT);
    expect(state?.log.total).toBe(SAFE_APPROVAL_LOG_LIMIT + 1);
  });
});

describe('approval devices on the Safe socket (ADR 0038)', () => {
  async function start(withRegistry: boolean): Promise<string> {
    const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
    server = await startSecretHttpServer({
      socketPath,
      keyring,
      ...(withRegistry ? { approvalStatePath: path } : {}),
      resolveSecret: () => Promise.reject(new Error('unused')),
    });
    return socketPath;
  }

  it('offers device approval and relays enrollment, listing and removal', async () => {
    const socketPath = await start(true);
    await assertSecretSafeOperation(socketPath, 'device-approval');
    await assertSecretSafeOperation(socketPath, 'secret-protection');
    const first = device();
    const second = device();
    // The live clock: these statements are made for now, not for the fixed test time.
    const live = (subject: TestDevice, statement: DeviceApprovalStatement) =>
      signed(subject, {
        ...statement,
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
      });
    await enrollSafeApprovalDevice({
      socketPath,
      enrollment: { enrollment: live(first, enrollmentOf(first).statement) },
    });
    // The Server relays the add; the reason for a refusal reaches it, never key material.
    await expect(
      enrollSafeApprovalDevice({
        socketPath,
        enrollment: { enrollment: live(second, enrollmentOf(second).statement) },
      }),
    ).rejects.toEqual(new SafeApprovalRefusedError('approval-required'));
    await enrollSafeApprovalDevice({
      socketPath,
      enrollment: {
        enrollment: live(second, enrollmentOf(second).statement),
        approval: live(first, additionOf(first, second).statement),
      },
    });
    const listed = await listSafeApprovalDevices({ socketPath });
    expect(listed.devices.map((d) => d.keyId)).toEqual([first.keyId, second.keyId]);
    expect(listed.log.map((entry) => entry.event)).toEqual(['first-use', 'added']);
    expect(
      await removeSafeApprovalDevice({
        socketPath,
        approval: live(first, removalOf(first, second).statement),
      }),
    ).toBe(second.keyId);
  });

  it('names a malformed enrollment as such on the socket too', async () => {
    const socketPath = await start(true);
    const first = device();
    const statement = {
      ...common(first, { seconds: 301 }),
      kind: 'device-enroll',
      device: deviceFields(first),
    };
    await expect(
      enrollSafeApprovalDevice({
        socketPath,
        enrollment: { enrollment: rawSigned(first, statement) },
      }),
    ).rejects.toEqual(new SafeApprovalRefusedError('malformed'));
  });

  it('tells the Server when the registry needs the host reset', async () => {
    const socketPath = await start(true);
    await writeFile(path, '{"format":1', { mode: 0o600 });
    await expect(listSafeApprovalDevices({ socketPath })).rejects.toEqual(
      new SafeApprovalRefusedError('damaged'),
    );
  });

  it('offers nothing without a registry', async () => {
    const socketPath = await start(false);
    await expect(assertSecretSafeOperation(socketPath, 'device-approval')).rejects.toBeInstanceOf(
      SecretSafeOutdatedError,
    );
    await expect(
      enrollSafeApprovalDevice({ socketPath, enrollment: { enrollment: enrollmentOf(device()) } }),
    ).rejects.toBeInstanceOf(SafeApprovalRefusedError);
  });
});

describe('protected built-in secrets on the Safe socket (ADR 0038)', () => {
  const projectId = 'shop';
  const peer = '1'.repeat(64);
  const registry = new SecretPlaceholderRegistry();
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const identity = { projectId, secretId: 'secret_one' };
  const valueFingerprint = ({ keyId, nonce, ciphertext }: BuiltinSecretSource['secret']) =>
    hash(canonicalJson({ keyId, nonce, ciphertext }));
  const makeBinding = (binding = identity, version = 1): SafeImportBinding => ({
    ...binding,
    version,
    name: binding.secretId.toUpperCase(),
    owner: { kind: 'project', projectId },
    importKeyId: keyring.importKey.keyId,
  });
  const approve = (
    signer: TestDevice,
    fields:
      | Omit<
          Extract<DeviceApprovalStatement, { kind: 'protection' }>,
          keyof ReturnType<typeof common>
        >
      | Omit<Extract<DeviceApprovalStatement, { kind: 'value' }>, keyof ReturnType<typeof common>>
      | Omit<Extract<DeviceApprovalStatement, { kind: 'http' }>, keyof ReturnType<typeof common>>
      | Omit<Extract<DeviceApprovalStatement, { kind: 'cli' }>, keyof ReturnType<typeof common>>
      | Omit<Extract<DeviceApprovalStatement, { kind: 'resume' }>, keyof ReturnType<typeof common>>,
  ) => signed(signer, { ...common(signer, { issuedAt: new Date() }), ...fields });
  async function start(
    resolveSecret = () => Promise.reject<Uint8Array>(new Error('unexpected Doppler source')),
  ) {
    const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
    server = await startSecretHttpServer({
      socketPath,
      keyring,
      approvalStatePath: path,
      placeholders: () => registry,
      placeholderPeerProject: (fingerprint) => (fingerprint === peer ? projectId : undefined),
      resolveSecret,
      releaseLogPath: join(root, 'releases.json'),
      transport: async (request) => {
        await request.authorizeRequest();
        return { status: 200, body: '{"ok":true}' };
      },
    });
    return socketPath;
  }

  async function enrollLive(socketPath: string) {
    const signer = device();
    await enrollSafeApprovalDevice({
      socketPath,
      enrollment: {
        enrollment: signed(signer, {
          ...common(signer, { issuedAt: new Date() }),
          kind: 'device-enroll',
          device: deviceFields(signer),
        }),
      },
    });
    return signer;
  }

  async function stored(
    socketPath: string,
    binding: SafeImportBinding,
    approval?: DeviceSignedApproval,
    envelope = sealForSafe(keyring.importKey.publicKey, binding, Buffer.from('the-long-secret')),
  ) {
    const result = await importSafeSecret({
      socketPath,
      binding,
      envelope,
      approval,
    });
    const { secretId: id, projectId, owner, name, version } = binding;
    return {
      storage: 'builtin',
      reference: name,
      ownerKey: result.ownerKey,
      secret: { ...result.sealed, id, projectId, owner, name, version },
    } satisfies BuiltinSecretSource;
  }

  const protectionRequest = (
    signer: TestDevice,
    source: BuiltinSecretSource,
    protection: 'device' | 'canary' = 'device',
  ) => {
    const { storage, secret, ownerKey } = source;
    const { id: secretId, projectId, version, keyId, nonce, ciphertext } = secret;
    return {
      projectId,
      secretId,
      current: { storage, secret, ownerKey },
      approval: approve(signer, {
        projectId,
        secretId,
        kind: 'protection',
        protection,
        current: { version, valueSha256: hash(canonicalJson({ keyId, nonce, ciphertext })) },
      }),
    };
  };
  const protect = (socketPath: string, ...args: Parameters<typeof protectionRequest>) =>
    accessSafeSecretProtection({ socketPath, ...protectionRequest(...args) });

  it('advances a stopped project on shared canary use and persists the alert and resume fence', async () => {
    let socketPath = await start();
    await assertSafeEmergencyCapability(socketPath);
    const signer = await enrollLive(socketPath);
    const canary = await stored(socketPath, makeBinding());
    const ordinary = await stored(socketPath, makeBinding({ projectId, secretId: 'other' }));
    const staleProtection = protectionRequest(signer, canary);
    await protect(socketPath, signer, canary, 'canary');
    await refused(accessSafeSecretProtection({ socketPath, ...staleProtection }), 'malformed');
    const placeholder = await issueSecretPlaceholder({
      socketPath,
      source: { storage: ordinary.storage, ownerKey: ordinary.ownerKey, secret: ordinary.secret },
      request: {
        projectId,
        peerFingerprint: peer,
        purpose: 'cli',
        destinations: ['api.example.com'],
        ttlSeconds: 30,
      },
    });
    const target = 'shared-project';
    const cause = { kind: 'manual', personId: 'anna' } as const;
    const stop = () =>
      accessSafeEmergency(socketPath, {
        action: 'stop',
        projectId: target,
        personId: cause.personId,
      });
    const first = await stop();
    expect(first.state).toMatchObject({ stopped: true, sequence: 1, cause });
    expect(await stop()).toEqual(first);
    const stale = approve(signer, { kind: 'resume', projectId: target, stopSequence: 1, cause });
    const release = (source: BuiltinSecretSource, useProjectId: string) =>
      releaseSecretValue({
        socketPath,
        projectId: useProjectId,
        source: { storage: source.storage, ownerKey: source.ownerKey, secret: source.secret },
      });
    await refused(release(canary, target), 'canary-triggered');
    await refused(release(ordinary, 'third-project'), 'project-stopped');
    expect(registry.coversHost(peer, 'api.example.com')).toBe(false);
    await expect(
      renewSecretPlaceholder({
        socketPath,
        request: {
          placeholder: placeholder.placeholder,
          destinations: ['api.example.com'],
          ttlSeconds: 30,
        },
      }),
    ).rejects.toThrow();
    const authorize = vi.fn(async () => true);
    await refused(
      useSecretHttp({
        socketPath,
        projectId: target,
        request: {
          url: 'https://api.example.com/data',
          secretAlias: ordinary.reference,
          auth: { kind: 'static', header: 'authorization', scheme: 'Bearer' },
        },
        secrets: [ordinary],
        authorize,
      }),
      'project-stopped',
    );
    expect(authorize).not.toHaveBeenCalled();
    const newBinding = makeBinding({ projectId, secretId: 'new_secret' });
    await refused(stored(socketPath, newBinding), 'project-stopped');
    expect((await stop()).state).toMatchObject({
      stopped: true,
      sequence: 2,
      cause: { kind: 'canary', secretId: canary.secret.id },
    });
    await server?.close();
    socketPath = await start();
    await refused(
      accessSafeEmergency(socketPath, { action: 'resume', projectId: target, approval: stale }),
      'malformed',
    );
    const pending = (await accessSafeEmergency(socketPath, { action: 'incidents' })).incidents;
    expect(pending).toMatchObject([
      { projectId: target, sequence: 2, usedInProjectId: target },
      { projectId, sequence: 1, ownerProjectId: projectId },
    ]);
    const resume = approve(signer, {
      kind: 'resume',
      projectId: target,
      stopSequence: 2,
      cause: { kind: 'canary', secretId: canary.secret.id },
    });
    expect(
      (
        await accessSafeEmergency(socketPath, {
          action: 'resume',
          projectId: target,
          approval: resume,
        })
      ).state,
    ).toEqual({ projectId: target, stopped: false, lastSequence: 2 });
    expect((await stop()).state).toMatchObject({ stopped: true, sequence: 3 });
    await refused(
      accessSafeEmergency(socketPath, { action: 'resume', projectId: target, approval: resume }),
      'malformed',
    );
    await accessSafeEmergency(socketPath, {
      action: 'acknowledge',
      projectId: target,
      sequence: 2,
      cursor: 1,
    });
    expect((await readSafeApprovalState(path, SAFE))?.emergency?.recent).toHaveLength(2);
    await publishCanaryAlerts(path, 2, [
      {
        projectId: target,
        sequence: 4,
        at: new Date().toISOString(),
        ownerProjectId: projectId,
        usedInProjectId: target,
        secretId: 'staged-but-uncommitted',
      },
    ]);
    expect((await accessSafeEmergency(socketPath, { action: 'incidents' })).incidents).toHaveLength(
      1,
    );
    for (let attempt = 0; attempt < 35; attempt++) {
      await refused(release(canary, target), 'canary-triggered');
    }
    const head = await accessSafeEmergency(socketPath, { action: 'incidents' });
    const tail = await accessSafeEmergency(socketPath, {
      action: 'incidents',
      after: head.incidents?.at(-1)?.cursor,
      through: head.through,
    });
    const all = [...(head.incidents ?? []), ...(tail.incidents ?? [])];
    expect(all).toHaveLength(71);
    expect(all.every(({ secretId }) => secretId === canary.secret.id)).toBe(true);
    expect((await stop()).state).toMatchObject({ stopped: true, sequence: 38 });
    expect((await readSafeApprovalState(path, SAFE))?.emergency?.total).toBe(72);
    const outbox = `${path}.canary-alerts`;
    const parked = `${outbox}.parked`;
    await rename(outbox, parked);
    await writeFile(outbox, 'outbox directory is temporarily unavailable');
    await refused(release(canary, 'outbox-failure-project'), 'canary-triggered');
    await refused(release(ordinary, 'outbox-failure-project'), 'project-stopped');
    expect(
      (await readSafeApprovalState(path, SAFE))?.emergency?.pending.map(({ cursor }) => cursor),
    ).toEqual([73, 74]);
    await rm(outbox);
    await rename(parked, outbox);
    await writeFile(
      join(outbox, '73.json'),
      JSON.stringify({ ...all[0], cursor: 73, projectId: 'stale' }),
    );
    const recovered = await accessSafeEmergency(socketPath, { action: 'incidents', after: 72 });
    expect(recovered.incidents).toMatchObject([
      { cursor: 73, projectId: 'outbox-failure-project' },
      { cursor: 74, projectId },
    ]);
    await writeFile(join(outbox, '73.json'), '{damaged');
    expect(
      (await accessSafeEmergency(socketPath, { action: 'incidents', after: 72 })).incidents,
    ).toMatchObject([{ cursor: 73, projectId: 'outbox-failure-project' }, { cursor: 74 }]);
    expect((await readSafeApprovalState(path, SAFE))?.emergency?.pending).toEqual([]);
    const sync = vi
      .spyOn(approvalStore, 'syncDirectory')
      .mockRejectedValueOnce(new Error('outbox sync failed'));
    try {
      await refused(release(canary, 'sync-failure-project'), 'canary-triggered');
      expect(sync).toHaveBeenCalledOnce();
      expect(
        (
          await accessSafeEmergency(socketPath, {
            action: 'status',
            projectId: 'independent',
          })
        ).state,
      ).toMatchObject({ stopped: false });
    } finally {
      sync.mockRestore();
    }
  });
  it('blocks new and in-flight Doppler releases while another project can still use the Safe', async () => {
    let onStart!: () => void;
    let finish!: (value: Uint8Array) => void;
    const started = new Promise<void>((resolve) => {
      onStart = resolve;
    });
    const value = new Promise<Uint8Array>((resolve) => {
      finish = resolve;
    });
    const resolver = vi.fn(() => {
      onStart();
      return value;
    });
    const socketPath = await start(resolver);
    const source = {
      dopplerProject: 'doppler',
      dopplerConfig: 'production',
      secretName: 'TOKEN',
      token: 'test-token',
    };
    const release = (id: string) => releaseSecretValue({ socketPath, projectId: id, source });
    const pending = refused(release(projectId), 'project-stopped');
    await started;
    await accessSafeEmergency(socketPath, { action: 'stop', projectId, personId: 'anna' });
    finish(Buffer.from('test-value'));
    await pending;
    await refused(release(projectId), 'project-stopped');
    expect(resolver).toHaveBeenCalledOnce();
    resolver.mockResolvedValueOnce(Buffer.from('independent'));
    expect((await release('independent')).toString()).toBe('independent');
  });

  it('binds HTTP to the request and consumes once across parallel calls and restart', async () => {
    let socketPath = await start();
    const signer = await enrollLive(socketPath);
    const secret = await stored(socketPath, makeBinding());
    await protect(socketPath, signer, secret);
    const request = {
      url: 'https://api.example.com/data',
      secretAlias: secret.reference,
      auth: { kind: 'static', header: 'authorization', scheme: 'Bearer' },
    } as const;
    const run = (approval?: DeviceSignedApproval, url: string = request.url, source = secret) =>
      useSecretHttp({
        socketPath,
        projectId,
        request: { ...request, url },
        secrets: [source],
        approval,
        authorize: async () => true,
      });
    const statement = {
      kind: 'http',
      projectId,
      host: 'api.example.com',
      requestSha256: hash(deviceApprovalRequestPreimage('http', request)),
      secrets: [
        {
          alias: secret.reference,
          ownerProjectId: projectId,
          secretId: secret.secret.id,
          valueSha256: valueFingerprint(secret.secret),
          version: 1,
        },
      ],
    } as const;
    const valid = { ...statement, secrets: [...statement.secrets] };
    const approval = approve(signer, valid);
    await refused(run(), 'approval-required');
    await refused(run(approval, 'https://api.example.com/elsewhere'), 'malformed');
    await refused(run(approve(signer, { ...valid, host: 'other.example.com' })), 'malformed');
    await refused(run(approve(signer, { ...valid, projectId: 'other' })), 'malformed');
    await refused(
      run(
        approve(signer, {
          ...valid,
          secrets: [
            {
              alias: secret.reference,
              ownerProjectId: projectId,
              secretId: secret.secret.id,
              valueSha256: valueFingerprint(secret.secret),
              version: 2,
            },
          ],
        }),
      ),
      'malformed',
    );
    const otherOwner = await stored(socketPath, {
      ...makeBinding(),
      projectId: 'other',
      owner: { kind: 'project', projectId: 'other' },
    });
    await refused(run(approval, request.url, otherOwner), 'malformed');
    const results = await Promise.allSettled([run(approval), run(approval)]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: new SafeApprovalRefusedError('replayed'),
    });
    await server?.close();
    socketPath = await start();
    await refused(run(approval), 'replayed');
  });

  it('binds mixed CLI delivery and caps renewals at the signed end', async () => {
    const socketPath = await start();
    const signer = await enrollLive(socketPath);
    const second = { projectId, secretId: 'secret_two' };
    const plain = await stored(socketPath, makeBinding());
    const placeholderSource = await stored(socketPath, makeBinding(second));
    await protect(socketPath, signer, plain);
    await protect(socketPath, signer, placeholderSource);
    const request = {
      command: ['/usr/bin/example'],
      secrets: [
        { secretAlias: plain.reference, env: 'PLAIN', plaintext: true as const },
        { secretAlias: placeholderSource.reference, env: 'PLACEHOLDER' },
      ],
    };
    const approval = approve(signer, {
      kind: 'cli',
      projectId,
      requestSha256: hash(deviceApprovalRequestPreimage('cli', request)),
      secrets: [
        {
          alias: plain.reference,
          env: 'PLAIN',
          ownerProjectId: projectId,
          secretId: plain.secret.id,
          valueSha256: valueFingerprint(plain.secret),
          version: 1,
          delivery: 'plaintext',
        },
        {
          alias: placeholderSource.reference,
          env: 'PLACEHOLDER',
          ownerProjectId: projectId,
          secretId: placeholderSource.secret.id,
          valueSha256: valueFingerprint(placeholderSource.secret),
          version: 1,
          delivery: 'placeholder',
          destinations: ['api.example.com'],
        },
      ],
    });
    const deliveries = [
      { delivery: 'plaintext', source: plain },
      {
        delivery: 'placeholder',
        source: placeholderSource,
        placeholder: {
          purpose: 'cli',
          projectId,
          peerFingerprint: peer,
          destinations: ['api.example.com'],
          ttlSeconds: 900,
        },
      },
    ] satisfies Parameters<typeof releaseSafeCliSecrets>[0]['deliveries'];
    const run = () =>
      releaseSafeCliSecrets({ socketPath, projectId, request, approval, deliveries });
    await refused(
      releaseSafeCliSecrets({
        socketPath,
        projectId,
        request,
        approval,
        deliveries: [deliveries[0]!, { delivery: 'plaintext', source: placeholderSource }],
      }),
      'malformed',
    );
    const { statement } = approval;
    if (statement.kind !== 'cli') throw new Error('expected a CLI statement');
    await refused(
      releaseSafeCliSecrets({
        socketPath,
        projectId,
        request,
        deliveries,
        approval: signed(signer, {
          ...statement,
          secrets: statement.secrets.map((entry) => ({
            ...entry,
            alias: entry.alias === plain.reference ? placeholderSource.reference : plain.reference,
          })),
        }),
      }),
      'malformed',
    );
    const destination = deliveries[1]!;
    if (destination.delivery !== 'placeholder') throw new Error('expected a placeholder delivery');
    await refused(
      releaseSafeCliSecrets({
        socketPath,
        projectId,
        request,
        approval,
        deliveries: [
          deliveries[0]!,
          {
            ...destination,
            placeholder: {
              ...destination.placeholder,
              destinations: ['other.example.com'],
            },
          },
        ],
      }),
      'malformed',
    );
    const audit = vi
      .spyOn(releaseLog, 'recordSafeRelease')
      .mockRejectedValueOnce(new Error('audit unavailable'));
    try {
      await expect(run()).rejects.toThrow();
    } finally {
      audit.mockRestore();
    }
    const [cleartext, placeholder] = await run();
    expect(cleartext).toEqual({
      delivery: 'plaintext',
      value: Buffer.from('the-long-secret').toString('base64'),
    });
    expect(placeholder?.delivery).toBe('placeholder');
    if (placeholder?.delivery !== 'placeholder') throw new Error('expected a placeholder');
    expect(placeholder.expiresAt).toBe(approval.statement.expiresAt);
    const renewed = await renewSecretPlaceholder({
      socketPath,
      request: {
        placeholder: placeholder.placeholder,
        destinations: ['api.example.com'],
        ttlSeconds: 900,
      },
    });
    expect(renewed.expiresAt).toBe(approval.statement.expiresAt);
    await refused(run(), 'replayed');
    await revokeSecretPlaceholder({
      socketPath,
      request: { placeholder: placeholder.placeholder },
    });
    await expect(
      renewSecretPlaceholder({
        socketPath,
        request: {
          placeholder: placeholder.placeholder,
          destinations: ['api.example.com'],
          ttlSeconds: 900,
        },
      }),
    ).rejects.toThrow();
  });

  it('invalidates an in-flight CLI delivery when the same value receives a new protection revision', async () => {
    const socketPath = await start();
    const signer = await enrollLive(socketPath);
    const source = await stored(socketPath, makeBinding());
    await protect(socketPath, signer, source);
    const approval = approve(signer, {
      kind: 'cli',
      projectId,
      requestSha256: 'a'.repeat(64),
      secrets: [
        {
          alias: source.reference,
          env: 'TOKEN',
          secretId: source.secret.id,
          ownerProjectId: projectId,
          version: 1,
          valueSha256: valueFingerprint(source.secret),
          delivery: 'placeholder',
          destinations: ['api.example.com'],
        },
      ],
    });
    const fence = createCliApprovalFence(
      { approvalStatePath: path, keyring },
      new AbortController().signal,
    );
    await fence.authorize(approval, [source.secret], false);
    await protect(socketPath, signer, source);
    await refused(fence.recheck([source.secret]), 'approval-required');
  });

  it('allows different delivery modes for two environment bindings of the same secret', async () => {
    const socketPath = await start();
    const signer = await enrollLive(socketPath);
    const source = await stored(socketPath, makeBinding());
    await protect(socketPath, signer, source);
    const request = {
      command: ['/usr/bin/example'],
      secrets: [
        { secretAlias: source.reference, env: 'PLAIN', plaintext: true as const },
        { secretAlias: source.reference, env: 'PROXY' },
      ],
    };
    const secret = {
      alias: source.reference,
      secretId: source.secret.id,
      valueSha256: valueFingerprint(source.secret),
      ownerProjectId: projectId,
      version: 1,
    };
    const approval = approve(signer, {
      kind: 'cli',
      projectId,
      requestSha256: hash(deviceApprovalRequestPreimage('cli', request)),
      secrets: [
        { ...secret, env: 'PLAIN', delivery: 'plaintext' },
        { ...secret, env: 'PROXY', delivery: 'placeholder', destinations: ['api.example.com'] },
      ],
    });
    const output = await releaseSafeCliSecrets({
      socketPath,
      projectId,
      request,
      approval,
      deliveries: [
        { delivery: 'plaintext', source },
        {
          delivery: 'placeholder',
          source,
          placeholder: {
            purpose: 'cli',
            projectId,
            peerFingerprint: peer,
            destinations: ['api.example.com'],
            ttlSeconds: 900,
          },
        },
      ],
    });
    expect(output.map(({ delivery }) => delivery)).toEqual(['plaintext', 'placeholder']);
    const placeholder = output[1];
    if (placeholder?.delivery === 'placeholder') {
      await revokeSecretPlaceholder({
        socketPath,
        request: { placeholder: placeholder.placeholder },
      });
    }
  });

  it('revokes an existing placeholder when protection is enabled', async () => {
    const socketPath = await start();
    const signer = await enrollLive(socketPath);
    const original = await stored(socketPath, makeBinding());
    const { storage, secret, ownerKey } = original;
    const source = { storage, secret, ownerKey };
    const request = {
      purpose: 'cli' as const,
      projectId,
      peerFingerprint: peer,
      destinations: ['api.example.com'],
      ttlSeconds: 900,
    };
    const before = await issueSecretPlaceholder({ socketPath, request, source });
    await protect(socketPath, signer, original);
    await expect(
      renewSecretPlaceholder({
        socketPath,
        request: {
          placeholder: before.placeholder,
          destinations: request.destinations,
          ttlSeconds: 900,
        },
      }),
    ).rejects.toThrow();
    await expect(issueSecretPlaceholder({ socketPath, request, source })).rejects.toThrow();
  });

  it('rechecks legacy plaintext release after its audit write', async () => {
    const socketPath = await start();
    const signer = await enrollLive(socketPath);
    const original = await stored(socketPath, makeBinding());
    const { storage, secret, ownerKey } = original;
    let observed!: () => void;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      observed = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    const log = vi.spyOn(releaseLog, 'recordSafeRelease').mockImplementationOnce(async () => {
      observed();
      await resume;
    });
    const answer = releaseSecretValue({
      socketPath,
      projectId,
      source: { storage, secret, ownerKey },
    });
    try {
      await pending;
      await protect(socketPath, signer, original);
      release();
      await refused(answer, 'approval-required');
    } finally {
      release();
      log.mockRestore();
    }
  });

  it('keeps protection when a legacy registry is restored over the activation link', async () => {
    const socketPath = await start();
    const signer = await enrollLive(socketPath);
    const original = await stored(socketPath, makeBinding());
    const legacy = await readFile(path);
    await protect(socketPath, signer, original);
    await rm(path);
    await writeFile(path, legacy);
    expect(await accessSafeSecretProtection({ socketPath, ...identity })).toMatchObject({
      protection: 'device',
      version: 1,
    });
    const { storage, secret, ownerKey } = original;
    await refused(
      releaseSecretValue({ socketPath, projectId, source: { storage, secret, ownerKey } }),
      'approval-required',
    );
  });

  it('allows unsigned delivery after a signed change for the current protected value', async () => {
    const socketPath = await start();
    const signer = await enrollLive(socketPath);
    const original = await stored(socketPath, makeBinding());
    const protectedValue = await protect(socketPath, signer, original);
    const approval = approve(signer, {
      ...identity,
      kind: 'protection',
      protection: 'none',
      revision: protectedValue.revision!,
      current: { version: protectedValue.version!, valueSha256: protectedValue.valueSha256! },
    });
    await expect(
      accessSafeSecretProtection({ socketPath, ...identity, approval }),
    ).resolves.toMatchObject({
      protection: 'none',
    });
    expect((await readSafeApprovalState(path))?.protections).toEqual([]);
    const { storage, secret, ownerKey } = original;
    expect(
      await releaseSecretValue({ socketPath, projectId, source: { storage, secret, ownerKey } }),
    ).toEqual(Buffer.from('the-long-secret'));
    const stale = signed(signer, {
      ...approval.statement,
      approvalId: randomBytes(16).toString('base64url'),
    });
    await protect(socketPath, signer, original);
    await refused(
      accessSafeSecretProtection({ socketPath, ...identity, approval: stale }),
      'malformed',
    );
  });

  it('rejects a restored protection store associated with another Safe', async () => {
    const socketPath = await start();
    const signer = await enrollLive(socketPath);
    const original = await stored(socketPath, makeBinding());
    await protect(socketPath, signer, original);
    const state = await readSafeApprovalState(path);
    await writeFile(path, JSON.stringify({ ...state, safe: 'f'.repeat(64) }));
    const { storage, secret, ownerKey } = original;
    await refused(
      releaseSecretValue({ socketPath, projectId, source: { storage, secret, ownerKey } }),
      'damaged',
    );
  });

  it('rejects a parseable protection record missing its value fence', async () => {
    const socketPath = await start();
    const signer = await enrollLive(socketPath);
    const original = await stored(socketPath, makeBinding());
    await protect(socketPath, signer, original);
    const state = await readSafeApprovalState(path);
    await writeFile(
      path,
      JSON.stringify({
        ...state,
        protections: [{ projectId, secretId: identity.secretId, protection: 'device' }],
      }),
    );
    await refused(accessSafeSecretProtection({ socketPath, ...identity }), 'damaged');
  });

  it('fails closed if the protected state directory is lost', async () => {
    const socketPath = await start();
    const signer = await enrollLive(socketPath);
    const original = await stored(socketPath, makeBinding());
    await protect(socketPath, signer, original);
    await requireRestoredProtectionState(join(root, 'safe-master.key'), {
      uid: process.getuid?.() ?? 0,
      gid: process.getgid?.() ?? 0,
    });
    await refused(accessSafeSecretProtection({ socketPath, ...identity }), 'damaged');
    expect(await readlink(path)).toBe('safe-approvals.json.protection/state.json');
    await rm(`${path}.restore-pending`);
    expect(await accessSafeSecretProtection({ socketPath, ...identity })).toMatchObject({
      protection: 'device',
      version: 1,
    });
    const second = await stored(socketPath, makeBinding({ projectId, secretId: 'secret_two' }));
    await issueSecretPlaceholder({
      socketPath,
      request: {
        purpose: 'cli',
        projectId,
        peerFingerprint: peer,
        destinations: ['api.example.com'],
        ttlSeconds: 900,
      },
      source: { storage: second.storage, secret: second.secret, ownerKey: second.ownerKey },
    });
    await expect(registry.validateProtection(peer, 'api.example.com')).resolves.toBeUndefined();
    await rm(`${path}.protection`, { recursive: true });
    await expect(registry.validateProtection(peer, 'api.example.com')).rejects.toBeInstanceOf(
      SafeApprovalStateDamagedError,
    );
    await requestApprovalDeviceReset({ path });
    await refused(accessSafeSecretProtection({ socketPath, ...identity }), 'damaged');
    const { storage, secret, ownerKey } = original;
    await refused(
      releaseSecretValue({ socketPath, projectId, source: { storage, secret, ownerKey } }),
      'damaged',
    );
  });

  it('retains the version fence on reset and fails closed on damaged protection state', async () => {
    const socketPath = await start();
    const signer = await enrollLive(socketPath);
    const old = await stored(socketPath, makeBinding());
    const binding = makeBinding(identity, 2);
    const alternate = await stored(socketPath, binding);
    const previous = await protect(socketPath, signer, old);
    const downgrade = approve(signer, {
      ...identity,
      kind: 'protection',
      protection: 'none',
      revision: previous.revision!,
      current: { version: previous.version!, valueSha256: previous.valueSha256! },
    });
    await refused(stored(socketPath, binding), 'approval-required');
    const envelope = sealForSafe(keyring.importKey.publicKey, binding, Buffer.from('new-value'));
    const approval = approve(signer, {
      ...identity,
      kind: 'value',
      version: 2,
      bindingSha256: hash(safeImportBindingText(binding)),
      envelopeSha256: hash(canonicalJson(envelope)),
    });
    await refused(stored(socketPath, binding, approval), 'malformed');
    const updated = await stored(socketPath, binding, approval, envelope);
    await refused(
      accessSafeSecretProtection({ socketPath, ...identity, approval: downgrade }),
      'malformed',
    );
    await server?.close();
    const restartedSocket = await start();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(Date.parse(approval.statement.expiresAt) + 1));
      expect(await stored(restartedSocket, binding, approval, envelope)).toEqual(updated);
    } finally {
      vi.useRealTimers();
    }
    const request = {
      url: 'https://api.example.com/data',
      secretAlias: updated.reference,
      auth: { kind: 'static', header: 'authorization', scheme: 'Bearer' },
    } as const;
    const useApproval = approve(signer, {
      kind: 'http',
      projectId,
      host: 'api.example.com',
      requestSha256: hash(deviceApprovalRequestPreimage('http', request)),
      secrets: [
        {
          alias: updated.reference,
          ownerProjectId: projectId,
          secretId: binding.secretId,
          valueSha256: valueFingerprint(updated.secret),
          version: 2,
        },
      ],
    });
    const run = (secret: BuiltinSecretSource) =>
      useSecretHttp({
        socketPath,
        projectId,
        request,
        secrets: [secret],
        approval: useApproval,
        authorize: async () => true,
      });
    await refused(run(alternate), 'approval-required');
    await expect(run(updated)).resolves.toMatchObject({ status: 200 });
    const source = { storage: old.storage, secret: old.secret, ownerKey: old.ownerKey };
    await refused(releaseSecretValue({ socketPath, projectId, source }), 'approval-required');
    await requestApprovalDeviceReset({ path });
    expect(await accessSafeSecretProtection({ socketPath, ...identity })).toMatchObject({
      protection: 'device',
      version: 2,
    });
    await writeFile(join(`${path}.protection`, 'state.json'), 'damaged');
    await requestApprovalDeviceReset({ path });
    await refused(accessSafeSecretProtection({ socketPath, ...identity }), 'damaged');
    await refused(releaseSecretValue({ socketPath, projectId, source }), 'damaged');
  });
});

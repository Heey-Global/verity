import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { access, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEVICE_APPROVAL_DOMAIN,
  canonicalJson,
  deviceApprovalSigningText,
  type ApprovalDevice,
  type DeviceApprovalStatement,
  type DeviceSignedApproval,
} from '@verity/secret-contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  SAFE_APPROVAL_LOG_LIMIT,
  SafeApprovalRefusedError,
  SafeApprovalStateDamagedError,
  enrollApprovalDevice,
  readSafeApprovalState,
  removeApprovalDevice,
  listApprovalDevices,
  requestApprovalDeviceReset,
  safeApprovalResetPath,
  safeApprovalFingerprint,
  type SafeApprovalRefusal,
} from './safe-approval-devices.js';
import { createSafeKeyring } from './safe-keyring.js';
import {
  assertSecretSafeOperation,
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

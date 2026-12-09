import { createHash, createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto';
import { open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  DEVICE_APPROVAL_CLOCK_SKEW_SECONDS,
  SAFE_APPROVAL_DEVICES_MAX,
  approvalDeviceEnrollmentSchema,
  deviceApprovalIdSchema,
  deviceApprovalSigningText,
  deviceKeyIdSchema,
  deviceSignedApprovalSchema,
  isoUtcTimestampSchema,
  registeredApprovalDeviceSchema,
  type ApprovalDeviceEnrollment,
  type DeviceApprovalStatement,
  type DeviceSignedApproval,
  type RegisteredApprovalDevice,
} from '@verity/secret-contracts';
import { z } from 'zod';

/**
 * The Safe's registry of approval devices (ADR 0038). Devices sign approvals with a P-256
 * key held in their secure hardware; the Safe trusts only the keys in this registry, which
 * lives on its own state volume beside the master key. The Server relays enrollments and
 * removals but cannot make one: each needs a signature by a registered device, except the
 * first device of an empty registry, which is trusted on first use and logged.
 *
 * The same file records consumed approval IDs, so a statement is used once even across a
 * restart, and a log of every change. A host command clears the registry when no device
 * is left; nothing on the Safe socket can.
 */

/** Log entries kept, newest last. */
export const SAFE_APPROVAL_LOG_LIMIT = 256;
/** Unexpired approval IDs the Safe remembers at once. A full record refuses new approvals
 *  rather than forget one that could still be replayed. */
export const SAFE_CONSUMED_APPROVALS_MAX = 4096;
const STATE_MAX_BYTES = 2 * 1024 * 1024;

const logEntrySchema = z
  .object({
    at: isoUtcTimestampSchema,
    event: z.enum(['first-use', 'added', 'removed', 'reset']),
    /** The device the event is about; absent for a reset. */
    keyId: deviceKeyIdSchema.optional(),
    /** The registered device that signed the change. */
    by: deviceKeyIdSchema.optional(),
  })
  .strict();
const stateSchema = z
  .object({
    format: z.literal(1),
    devices: z.array(registeredApprovalDeviceSchema).max(SAFE_APPROVAL_DEVICES_MAX),
    consumed: z
      .array(
        z.object({ approvalId: deviceApprovalIdSchema, expiresAt: isoUtcTimestampSchema }).strict(),
      )
      .max(SAFE_CONSUMED_APPROVALS_MAX),
    log: z
      .object({
        since: isoUtcTimestampSchema,
        /** Every event since then, including entries no longer kept. */
        total: z.number().int().min(0),
        entries: z.array(logEntrySchema).max(SAFE_APPROVAL_LOG_LIMIT),
      })
      .strict()
      // A count below the kept entries was lowered by hand, which would hide a flood.
      .refine((log) => log.total >= log.entries.length),
  })
  .strict()
  .refine(
    (state) => new Set(state.devices.map((device) => device.keyId)).size === state.devices.length,
  );

export type SafeApprovalLogEntry = z.infer<typeof logEntrySchema>;
export type SafeApprovalState = z.infer<typeof stateSchema>;

/** Why the Safe refused; the code goes back to the Server, never key material. */
export const SAFE_APPROVAL_REFUSALS = [
  'wrong-safe',
  'wrong-kind',
  'not-yet-valid',
  'expired',
  'replayed',
  'unknown-device',
  'bad-key',
  'bad-signature',
  'approval-required',
  'already-registered',
  'registry-full',
  'not-registered',
  'last-device',
  'busy',
  'unavailable',
] as const;
export type SafeApprovalRefusal = (typeof SAFE_APPROVAL_REFUSALS)[number];

export class SafeApprovalRefusedError extends Error {
  constructor(readonly reason: SafeApprovalRefusal) {
    super(`The Safe refused the device approval (${reason}).`);
    this.name = 'SafeApprovalRefusedError';
  }
}

/** The state file is unreadable or would grow too large; the Safe accepts no approval. */
export class SafeApprovalStateDamagedError extends Error {
  constructor() {
    super('The Safe approval state is damaged.');
    this.name = 'SafeApprovalStateDamagedError';
  }
}

/** The state file beside the master key: device trust belongs to the volume of the values. */
export function safeApprovalStatePath(masterKeyPath: string): string {
  return join(dirname(masterKeyPath), 'safe-approvals.json');
}

/**
 * The `safe` every statement names: SHA-256 of the raw X25519 import key, as the app pins
 * it (ADR 0035). A signature for another Safe does not count here.
 */
export function safeApprovalFingerprint(importPublicKey: string): string {
  return createHash('sha256').update(Buffer.from(importPublicKey, 'base64')).digest('hex');
}

/** The key behind a public key string, or a refusal when it is not a P-256 point. */
function devicePublicKey(publicKey: string): KeyObject {
  const raw = Buffer.from(publicKey, 'base64url');
  if (raw.length !== 65 || raw[0] !== 4) throw new SafeApprovalRefusedError('bad-key');
  try {
    // Importing refuses a point that is not on the curve.
    return createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: raw.subarray(1, 33).toString('base64url'),
        y: raw.subarray(33).toString('base64url'),
      },
    });
  } catch {
    throw new SafeApprovalRefusedError('bad-key');
  }
}

/** The key ID of a public key: SHA-256 of the raw point. */
export function deviceKeyId(publicKey: string): string {
  return createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('hex');
}

function signatureHolds(publicKey: string, signed: DeviceSignedApproval): boolean {
  return verify(
    'sha256',
    Buffer.from(deviceApprovalSigningText(signed.statement), 'utf8'),
    { key: devicePublicKey(publicKey), dsaEncoding: 'ieee-p1363' },
    Buffer.from(signed.signature, 'base64url'),
  );
}

/** Time, Safe and replay checks every statement passes before its signature counts. */
function checkStatement(
  state: SafeApprovalState,
  statement: DeviceApprovalStatement,
  safe: string,
  now: Date,
): void {
  if (statement.safe !== safe) throw new SafeApprovalRefusedError('wrong-safe');
  const at = now.getTime();
  // The tolerance applies to `issuedAt` only; `expiresAt` is the signed end (ADR 0038).
  if (Date.parse(statement.issuedAt) > at + DEVICE_APPROVAL_CLOCK_SKEW_SECONDS * 1000) {
    throw new SafeApprovalRefusedError('not-yet-valid');
  }
  if (at >= Date.parse(statement.expiresAt)) throw new SafeApprovalRefusedError('expired');
  if (state.consumed.some((entry) => entry.approvalId === statement.approvalId)) {
    throw new SafeApprovalRefusedError('replayed');
  }
}

/**
 * Checks a statement signed by a registered device: Safe, time, replay and signature.
 * Returns the signing device. The caller consumes the approval ID in the same write as
 * the change it authorizes.
 */
export function verifyRegisteredApproval(
  state: SafeApprovalState,
  signed: DeviceSignedApproval,
  options: { safe: string; now: Date },
): RegisteredApprovalDevice {
  checkStatement(state, signed.statement, options.safe, options.now);
  const device = state.devices.find((entry) => entry.keyId === signed.statement.deviceKeyId);
  if (device === undefined) throw new SafeApprovalRefusedError('unknown-device');
  if (!signatureHolds(device.publicKey, signed)) {
    throw new SafeApprovalRefusedError('bad-signature');
  }
  return device;
}

/** The state with `statements` consumed and expired IDs dropped. */
function consume(
  state: SafeApprovalState,
  statements: readonly DeviceApprovalStatement[],
  now: Date,
): SafeApprovalState['consumed'] {
  const live = state.consumed.filter((entry) => Date.parse(entry.expiresAt) > now.getTime());
  const next = [
    ...live,
    ...statements.map(({ approvalId, expiresAt }) => ({ approvalId, expiresAt })),
  ];
  if (next.length > SAFE_CONSUMED_APPROVALS_MAX) throw new SafeApprovalRefusedError('busy');
  return next;
}

function withLog(
  state: SafeApprovalState,
  entries: readonly SafeApprovalLogEntry[],
): SafeApprovalState['log'] {
  return {
    since: state.log.since,
    total: state.log.total + entries.length,
    entries: [...state.log.entries, ...entries].slice(-SAFE_APPROVAL_LOG_LIMIT),
  };
}

/** How long a change waits for the file lock before it refuses as `busy`. */
const LOCK_WAIT_MS = 5_000;
/** A lock older than this was left by a process that died; changes take milliseconds. */
const LOCK_STALE_MS = 30_000;

/** Changes run one at a time per file, so two enrollments cannot both be first. */
const queues = new Map<string, Promise<unknown>>();

/**
 * One change at a time: in this process by a queue, across processes by a lock file, which
 * the host reset takes as well. Without it, a reset and an enrollment that read the file
 * together would each write their own result over the other's.
 */
function serialized<T>(path: string, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(path) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => withFileLock(path, work));
  queues.set(path, next);
  void next
    .finally(() => {
      if (queues.get(path) === next) queues.delete(path);
    })
    .catch(() => undefined);
  return next;
}

async function withFileLock<T>(path: string, work: () => Promise<T>): Promise<T> {
  const lock = `${path}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await (await open(lock, 'wx', 0o600)).close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const held = await stat(lock).catch(() => undefined);
      if (held !== undefined && Date.now() - held.mtimeMs > LOCK_STALE_MS) {
        await unlink(lock).catch(() => undefined);
        continue;
      }
      if (Date.now() >= deadline) throw new SafeApprovalRefusedError('busy');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  try {
    return await work();
  } finally {
    await unlink(lock).catch(() => undefined);
  }
}

/**
 * Registers a device. With an empty registry, its own enrollment suffices: trust on first
 * use, logged as such. Otherwise a registered device must sign a `device-add` for it.
 * Resolves after the registry is on disk.
 */
export async function enrollApprovalDevice(options: {
  path: string;
  safe: string;
  enrollment: ApprovalDeviceEnrollment;
  now?: () => Date;
}): Promise<RegisteredApprovalDevice> {
  const enrollment = approvalDeviceEnrollmentSchema.parse(options.enrollment);
  return await serialized(options.path, async () => {
    const now = (options.now ?? (() => new Date()))();
    const state = await readStateOrEmpty(options.path, now);
    const { statement } = enrollment.enrollment;
    if (statement.kind !== 'device-enroll') throw new SafeApprovalRefusedError('wrong-kind');
    checkStatement(state, statement, options.safe, now);
    // The schemas cannot hash: the key ID must name the key, and the enrollment must be
    // signed by that key, not by one already registered.
    if (deviceKeyId(statement.device.publicKey) !== statement.device.keyId) {
      throw new SafeApprovalRefusedError('bad-key');
    }
    if (!signatureHolds(statement.device.publicKey, enrollment.enrollment)) {
      throw new SafeApprovalRefusedError('bad-signature');
    }
    if (state.devices.some((device) => device.keyId === statement.device.keyId)) {
      throw new SafeApprovalRefusedError('already-registered');
    }
    if (state.devices.length >= SAFE_APPROVAL_DEVICES_MAX) {
      throw new SafeApprovalRefusedError('registry-full');
    }
    const at = now.toISOString();
    let entry: RegisteredApprovalDevice;
    let consumed: DeviceApprovalStatement[];
    let logEntry: SafeApprovalLogEntry;
    if (state.devices.length === 0) {
      // A device-add means the caller expects an existing registry; trusting the new key
      // on first use instead would be a silent downgrade.
      if (enrollment.approval !== undefined) throw new SafeApprovalRefusedError('unknown-device');
      entry = { ...statement.device, addedAt: at, addedBy: { kind: 'first-use' } };
      consumed = [statement];
      logEntry = { at, event: 'first-use', keyId: statement.device.keyId };
    } else {
      if (enrollment.approval === undefined) {
        throw new SafeApprovalRefusedError('approval-required');
      }
      const approver = verifyRegisteredApproval(state, enrollment.approval, {
        safe: options.safe,
        now,
      });
      entry = {
        ...statement.device,
        addedAt: at,
        addedBy: { kind: 'device', keyId: approver.keyId },
      };
      consumed = [statement, enrollment.approval.statement];
      logEntry = { at, event: 'added', keyId: statement.device.keyId, by: approver.keyId };
    }
    await writeState(options.path, {
      format: 1,
      devices: [...state.devices, entry],
      consumed: consume(state, consumed, now),
      log: withLog(state, [logEntry]),
    });
    console.warn(
      `verity-agent-gateway: approval device ${entry.keyId} registered (${logEntry.event})`,
    );
    return entry;
  });
}

/**
 * Removes a device by a registered device's signed `device-remove`, also its own. The last
 * device stays: removing it would reopen trust on first use without the host command.
 */
export async function removeApprovalDevice(options: {
  path: string;
  safe: string;
  approval: DeviceSignedApproval;
  now?: () => Date;
}): Promise<string> {
  const approval = deviceSignedApprovalSchema.parse(options.approval);
  return await serialized(options.path, async () => {
    const now = (options.now ?? (() => new Date()))();
    const state = await readStateOrEmpty(options.path, now);
    const { statement } = approval;
    if (statement.kind !== 'device-remove') throw new SafeApprovalRefusedError('wrong-kind');
    const approver = verifyRegisteredApproval(state, approval, { safe: options.safe, now });
    if (!state.devices.some((device) => device.keyId === statement.removedKeyId)) {
      throw new SafeApprovalRefusedError('not-registered');
    }
    if (state.devices.length === 1) throw new SafeApprovalRefusedError('last-device');
    const at = now.toISOString();
    await writeState(options.path, {
      format: 1,
      devices: state.devices.filter((device) => device.keyId !== statement.removedKeyId),
      consumed: consume(state, [statement], now),
      log: withLog(state, [
        { at, event: 'removed', keyId: statement.removedKeyId, by: approver.keyId },
      ]),
    });
    console.warn(
      `verity-agent-gateway: approval device ${statement.removedKeyId} removed by ${approver.keyId}`,
    );
    return statement.removedKeyId;
  });
}

/**
 * Clears the registry; the next enrollment is trusted on first use again. Only the host
 * command calls this, never the Safe socket. Consumed IDs and the log are kept.
 */
export function resetApprovalDevices(options: { path: string; now?: () => Date }): Promise<number> {
  return serialized(options.path, async () => {
    const now = (options.now ?? (() => new Date()))();
    const state = await readStateOrEmpty(options.path, now);
    await writeState(options.path, {
      format: 1,
      devices: [],
      consumed: state.consumed.filter((entry) => Date.parse(entry.expiresAt) > now.getTime()),
      log: withLog(state, [{ at: now.toISOString(), event: 'reset' }]),
    });
    return state.devices.length;
  });
}

/** The registry and log as stored; `undefined` before the first enrollment. */
export async function readSafeApprovalState(path: string): Promise<SafeApprovalState | undefined> {
  let raw: Buffer;
  try {
    raw = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  // A damaged file must not start over empty: that would reopen trust on first use.
  const parsed =
    raw.length > STATE_MAX_BYTES
      ? undefined
      : stateSchema.safeParse(safeJson(raw.toString('utf8')));
  if (parsed?.success !== true) throw new SafeApprovalStateDamagedError();
  return parsed.data;
}

async function readStateOrEmpty(path: string, now: Date): Promise<SafeApprovalState> {
  return (
    (await readSafeApprovalState(path)) ?? {
      format: 1,
      devices: [],
      consumed: [],
      log: { since: now.toISOString(), total: 0, entries: [] },
    }
  );
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function writeState(path: string, state: SafeApprovalState): Promise<void> {
  const text = `${JSON.stringify(stateSchema.parse(state))}\n`;
  // A state the next read would reject must not be written: it would stop every approval.
  if (Buffer.byteLength(text) > STATE_MAX_BYTES) throw new SafeApprovalStateDamagedError();
  const temporary = join(dirname(path), `.safe-approvals-${randomBytes(8).toString('hex')}`);
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  const directory = await open(dirname(path), 'r');
  try {
    await directory.sync().catch(() => undefined);
  } finally {
    await directory.close();
  }
}

const listFrameSchema = z.object({ type: z.literal('approval-devices') }).strict();
const enrollFrameSchema = z
  .object({ type: z.literal('approval-device-enroll'), enrollment: approvalDeviceEnrollmentSchema })
  .strict();
const removeFrameSchema = z
  .object({ type: z.literal('approval-device-remove'), approval: deviceSignedApprovalSchema })
  .strict();
export const approvalDevicesFrameSchema = z
  .object({
    type: z.literal('approval-devices'),
    devices: z.array(registeredApprovalDeviceSchema).max(SAFE_APPROVAL_DEVICES_MAX),
    log: z.array(logEntrySchema).max(SAFE_APPROVAL_LOG_LIMIT),
    /** Every event since the log began, including entries no longer kept. */
    total: z.number().int().min(0),
  })
  .strict();
export const approvalDeviceEnrolledFrameSchema = z
  .object({ type: z.literal('approval-device-enrolled'), device: registeredApprovalDeviceSchema })
  .strict();
export const approvalDeviceRemovedFrameSchema = z
  .object({ type: z.literal('approval-device-removed'), keyId: deviceKeyIdSchema })
  .strict();

/**
 * Answers an approval-device frame on the Safe socket, or `undefined` for any other
 * dialogue. A malformed frame of this family is refused here, never left to another one.
 * Without a registry path, which needs built-in storage, every such frame is refused.
 */
export async function answerApprovalDeviceFrame(
  frame: unknown,
  options: { path: string | undefined; safe: string | undefined; now?: () => Date },
): Promise<object | undefined> {
  const type = (frame as { type?: unknown } | null)?.type;
  if (typeof type !== 'string' || !type.startsWith('approval-device')) return undefined;
  const { path, safe } = options;
  if (path === undefined || safe === undefined) throw new SafeApprovalRefusedError('unavailable');
  if (listFrameSchema.safeParse(frame).success) {
    const state = await readSafeApprovalState(path);
    return {
      type: 'approval-devices',
      devices: state?.devices ?? [],
      log: state?.log.entries ?? [],
      total: state?.log.total ?? 0,
    } satisfies z.infer<typeof approvalDevicesFrameSchema>;
  }
  const enroll = enrollFrameSchema.safeParse(frame);
  if (enroll.success) {
    const device = await enrollApprovalDevice({
      path,
      safe,
      enrollment: enroll.data.enrollment,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    return { type: 'approval-device-enrolled', device } satisfies z.infer<
      typeof approvalDeviceEnrolledFrameSchema
    >;
  }
  const remove = removeFrameSchema.safeParse(frame);
  if (remove.success) {
    const keyId = await removeApprovalDevice({
      path,
      safe,
      approval: remove.data.approval,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    return { type: 'approval-device-removed', keyId } satisfies z.infer<
      typeof approvalDeviceRemovedFrameSchema
    >;
  }
  throw new SafeApprovalRefusedError('wrong-kind');
}

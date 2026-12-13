import { createHash, createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto';
import {
  link,
  mkdir,
  open,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { constants } from 'node:fs';
import {
  DEVICE_APPROVAL_CLOCK_SKEW_SECONDS,
  MAX_MANAGED_DEV_SERVER_SECRETS,
  canonicalJson,
  base64Schema,
  SAFE_APPROVAL_DEVICES_MAX,
  approvalDeviceEnrollmentSchema,
  deviceApprovalIdSchema,
  deviceApprovalSigningText,
  deviceKeyIdSchema,
  deviceSignedApprovalSchema,
  isoUtcTimestampSchema,
  emergencyStopStateSchema,
  safeCanaryIncidentSchema,
  safeQueuedCanaryIncidentSchema,
  registeredApprovalDeviceSchema,
  secretContractIdSchema,
  secretProtectionSchema,
  sha256HexSchema,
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
const SAFE_CONSUMED_APPROVALS_MAX = 4096;
const failedApprovalDirectories = new Set<string>();
const STATE_MAX_BYTES = 2 * 1024 * 1024;
const EMERGENCY_STATE_MAX_BYTES = 2 * 1024 * 1024;
const MAX_REGISTRY_FILE_BYTES = STATE_MAX_BYTES + EMERGENCY_STATE_MAX_BYTES + 64;

const logEntrySchema = z
  .object({
    at: isoUtcTimestampSchema,
    event: z.enum(['first-use', 'added', 'removed', 'reset']),
    /** The affected device, or the host marker fingerprint for a reset. */
    keyId: deviceKeyIdSchema.optional(),
    /** The registered device that signed the change. */
    by: deviceKeyIdSchema.optional(),
  })
  .strict();
const securityAlertLogSchema = z.array(logEntrySchema).max(SAFE_APPROVAL_LOG_LIMIT);

function isSecurityAlert(entry: SafeApprovalLogEntry): boolean {
  return entry.event === 'first-use' || entry.event === 'reset';
}

const importReceiptSchema = z
  .object({
    approvalId: deviceApprovalIdSchema,
    statementSha256: sha256HexSchema,
    ownerKey: z
      .object({ keyId: secretContractIdSchema, wrapped: base64Schema.min(1).max(128) })
      .strict(),
    nonce: base64Schema.length(16),
  })
  .strict();

const protectionEntrySchema = z
  .object({
    projectId: secretContractIdSchema,
    secretId: secretContractIdSchema,
    protection: secretProtectionSchema,
    version: z.number().int().positive().optional(),
    valueSha256: sha256HexSchema.optional(),
    revision: deviceApprovalIdSchema.optional(),
    importReceipt: importReceiptSchema.optional(),
  })
  .strict()
  .refine((entry) =>
    entry.protection === 'none' && entry.version === undefined
      ? entry.valueSha256 === undefined && entry.revision === undefined
      : entry.version !== undefined &&
        entry.valueSha256 !== undefined &&
        entry.revision !== undefined,
  );

/**
 * What a `dev-server` approval was first used with (ADR 0038): it covers restarts of the
 * same server until its signed end, but only while the signed statement is the same and
 * the protection of every secret is still the activation it was first released under.
 */
const devServerReuseSchema = z
  .object({
    statementSha256: sha256HexSchema,
    /** Per secret in release order, the protection revision; null where none is active. */
    revisions: z.array(deviceApprovalIdSchema.nullable()).max(MAX_MANAGED_DEV_SERVER_SECRETS),
  })
  .strict();
type DevServerReuse = z.infer<typeof devServerReuseSchema>;

/** The record a reusable statement is consumed with, or undefined for a single use. */
function reuseRecord(
  statement: DeviceApprovalStatement,
  revisions: readonly (string | null)[] | undefined,
): DevServerReuse | undefined {
  if (revisions === undefined || statement.kind !== 'dev-server') return undefined;
  return {
    statementSha256: createHash('sha256')
      .update(deviceApprovalSigningText(statement), 'utf8')
      .digest('hex'),
    revisions: [...revisions],
  };
}

const stateSchema = z
  .object({
    format: z.literal(1),
    safe: sha256HexSchema.optional(),
    protections: z.array(protectionEntrySchema).optional(),
    emergency: z
      .object({
        capacityExhausted: z.literal(true).optional(),
        stops: z.array(emergencyStopStateSchema),
        recent: z.array(safeCanaryIncidentSchema).max(64),
        pending: z.array(safeQueuedCanaryIncidentSchema),
        total: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      })
      .strict()
      .optional(),
    devices: z.array(registeredApprovalDeviceSchema).max(SAFE_APPROVAL_DEVICES_MAX),
    consumed: z
      .array(
        z
          .object({
            approvalId: deviceApprovalIdSchema,
            expiresAt: isoUtcTimestampSchema,
            reuse: devServerReuseSchema.optional(),
          })
          .strict(),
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
  'malformed',
  'damaged',
  'project-stopped',
  'canary-triggered',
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

function pendingRestorePath(path: string): string {
  return `${path}.restore-pending`;
}

/** Written by the trusted host before installing a restored master key. */
export async function requireRestoredProtectionState(
  masterKeyPath: string,
  owner: { uid: number; gid: number },
): Promise<void> {
  const marker = pendingRestorePath(safeApprovalStatePath(masterKeyPath));
  const handle = await open(
    marker,
    constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    if (!(await handle.stat()).isFile()) throw new SafeApprovalStateDamagedError();
    await handle.chown(owner.uid, owner.gid);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await syncRegistryDirectory(dirname(marker));
}

export function restoredProtectionPending(masterKeyPath: string): Promise<boolean> {
  return restorePending(safeApprovalStatePath(masterKeyPath));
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
function deviceKeyId(publicKey: string): string {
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
  reuse?: readonly (string | null)[],
): void {
  if (statement.safe !== safe) throw new SafeApprovalRefusedError('wrong-safe');
  const at = now.getTime();
  // The tolerance applies to `issuedAt` only; `expiresAt` is the signed end (ADR 0038).
  if (Date.parse(statement.issuedAt) > at + DEVICE_APPROVAL_CLOCK_SKEW_SECONDS * 1000) {
    throw new SafeApprovalRefusedError('not-yet-valid');
  }
  if (at >= Date.parse(statement.expiresAt)) throw new SafeApprovalRefusedError('expired');
  const used = state.consumed.find((entry) => entry.approvalId === statement.approvalId);
  if (used === undefined) return;
  // Only a dev-server start may use a statement again, and only the very statement first
  // used, with every protection still at the activation it was first released under.
  const again = reuseRecord(statement, reuse);
  if (
    again === undefined ||
    used.reuse === undefined ||
    used.reuse.statementSha256 !== again.statementSha256 ||
    canonicalJson(used.reuse.revisions) !== canonicalJson(again.revisions)
  ) {
    throw new SafeApprovalRefusedError('replayed');
  }
}

/**
 * Checks a statement signed by a registered device: Safe, time, replay and signature.
 * `state` must come from inside the queue, after any pending host reset was applied.
 * Returns the signing device. The caller consumes the approval ID in the same write as
 * the change it authorizes.
 */
function verifyRegisteredApproval(
  state: SafeApprovalState,
  signed: DeviceSignedApproval,
  options: { safe: string; now: Date; reuse?: readonly (string | null)[] | undefined },
): RegisteredApprovalDevice {
  checkStatement(state, signed.statement, options.safe, options.now, options.reuse);
  return verifyRegisteredSignature(state, signed);
}

function verifyRegisteredSignature(state: SafeApprovalState, signed: DeviceSignedApproval) {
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
  reuse?: readonly (string | null)[],
): SafeApprovalState['consumed'] {
  const live = state.consumed.filter((entry) => Date.parse(entry.expiresAt) > now.getTime());
  const next = [
    ...live,
    ...statements
      // A reused statement keeps the record of its first use.
      .filter(({ approvalId }) => !live.some((entry) => entry.approvalId === approvalId))
      .map((statement) => {
        const record = reuseRecord(statement, reuse);
        const { approvalId, expiresAt } = statement;
        return record === undefined
          ? { approvalId, expiresAt }
          : { approvalId, expiresAt, reuse: record };
      }),
  ];
  if (next.length > SAFE_CONSUMED_APPROVALS_MAX) throw new SafeApprovalRefusedError('busy');
  return next;
}

function withLog(
  state: SafeApprovalState,
  entry: SafeApprovalLogEntry,
  archiveAvailable: boolean,
): SafeApprovalState['log'] {
  const entries = [...state.log.entries, entry];
  if (entries.length > SAFE_APPROVAL_LOG_LIMIT) {
    const ordinary = archiveAvailable
      ? 0
      : state.log.entries.findIndex((previous) => !isSecurityAlert(previous));
    entries.splice(Math.max(0, ordinary), 1);
  }
  return { since: state.log.since, total: state.log.total + 1, entries };
}

const securityAlertPath = (path: string) => `${path}.security-alerts`;

async function readSecurityAlertHistory(path: string): Promise<SafeApprovalLogEntry[]> {
  const file = await open(
    securityAlertPath(path),
    constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
  ).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
  if (file === undefined) return [];
  try {
    const stat = await file.stat();
    const maxBytes = 128 * 1024;
    if (!stat.isFile() || stat.size > maxBytes)
      throw new Error('Invalid Safe approval alert archive');
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error('Safe approval alert archive changed while reading');
    return securityAlertLogSchema.parse(safeJson(buffer.subarray(0, offset).toString('utf8')));
  } finally {
    await file.close();
  }
}

function mergeSecurityAlerts(entries: readonly SafeApprovalLogEntry[]): SafeApprovalLogEntry[] {
  return [
    ...new Map(
      entries
        .filter(isSecurityAlert)
        .map((entry) => [JSON.stringify([entry.event, entry.at, entry.keyId]), entry]),
    ).values(),
  ];
}

async function archiveEvictedSecurityAlert(
  path: string,
  log: SafeApprovalState['log'],
): Promise<boolean> {
  const oldest = log.entries[0];
  if (
    log.entries.length !== SAFE_APPROVAL_LOG_LIMIT ||
    oldest === undefined ||
    !isSecurityAlert(oldest)
  )
    return true;
  try {
    const history = await readSecurityAlertHistory(path);
    const updated = mergeSecurityAlerts([...history, oldest]).slice(-SAFE_APPROVAL_LOG_LIMIT);
    // Archive only a committed event, before the next registry write can evict it.
    await writeStateFile(securityAlertPath(path), JSON.stringify(updated), syncDirectory);
    return true;
  } catch {
    // The operator must still be able to remove a device or reset the registry.
    console.warn('verity-agent-gateway: could not archive a Safe approval security alert');
    return false;
  }
}

/** Changes run one at a time per file, so two enrollments cannot both be first. The
 *  gateway is the only process that writes the file: the host reset only leaves a marker
 *  (see {@link requestApprovalDeviceReset}), which this queue applies. */
const queues = new Map<string, Promise<unknown>>();

function serialized<T>(path: string, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(path) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  queues.set(path, next);
  void next
    .finally(() => {
      if (queues.get(path) === next) queues.delete(path);
    })
    .catch(() => undefined);
  return next;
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
  const parsed = approvalDeviceEnrollmentSchema.safeParse(options.enrollment);
  if (!parsed.success) throw new SafeApprovalRefusedError('malformed');
  const enrollment = parsed.data;
  return await serialized(options.path, async () => {
    const now = (options.now ?? (() => new Date()))();
    const state = await readStateOrEmpty(options.path, now, options.safe);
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
      // The contract already binds the add to this device; the Safe checks it again, as
      // this binding is what keeps a relayed statement from admitting the Server's key.
      const add = enrollment.approval.statement;
      // Defense in depth: the contract refuses another kind first, as `malformed`.
      if (add.kind !== 'device-add') throw new SafeApprovalRefusedError('wrong-kind');
      // Every field: the label and person the approving device signed for are the ones
      // the registry records, not ones the new device chose for itself.
      if (canonicalJson(add.device) !== canonicalJson(statement.device)) {
        throw new SafeApprovalRefusedError('malformed');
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
    const archiveAvailable = await archiveEvictedSecurityAlert(options.path, state.log);
    await writeState(options.path, {
      ...state,
      devices: [...state.devices, entry],
      consumed: consume(state, consumed, now),
      log: withLog(state, logEntry, archiveAvailable),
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
  expectedSignerPersonId?: string | undefined;
  now?: () => Date;
}): Promise<string> {
  const parsed = deviceSignedApprovalSchema.safeParse(options.approval);
  if (!parsed.success) throw new SafeApprovalRefusedError('malformed');
  const approval = parsed.data;
  return await serialized(options.path, async () => {
    const now = (options.now ?? (() => new Date()))();
    const state = await readStateOrEmpty(options.path, now, options.safe);
    const { statement } = approval;
    if (statement.kind !== 'device-remove') throw new SafeApprovalRefusedError('wrong-kind');
    const approver = verifyRegisteredApproval(state, approval, { safe: options.safe, now });
    if (
      options.expectedSignerPersonId !== undefined &&
      approver.personId !== options.expectedSignerPersonId
    )
      throw new SafeApprovalRefusedError('unknown-device');
    if (!state.devices.some((device) => device.keyId === statement.removedKeyId)) {
      throw new SafeApprovalRefusedError('not-registered');
    }
    if (state.devices.length === 1) throw new SafeApprovalRefusedError('last-device');
    const at = now.toISOString();
    const archiveAvailable = await archiveEvictedSecurityAlert(options.path, state.log);
    await writeState(options.path, {
      ...state,
      devices: state.devices.filter((device) => device.keyId !== statement.removedKeyId),
      consumed: consume(state, [statement], now),
      log: withLog(
        state,
        { at, event: 'removed', keyId: statement.removedKeyId, by: approver.keyId },
        archiveAvailable,
      ),
    });
    console.warn(
      `verity-agent-gateway: approval device ${statement.removedKeyId} removed by ${approver.keyId}`,
    );
    return statement.removedKeyId;
  });
}

/** The marker the host command leaves for a reset, beside the registry. */
export function safeApprovalResetPath(path: string): string {
  return `${path}.reset-requested`;
}

/**
 * Asks the gateway to clear the registry. Only the host command calls this, never the
 * Safe socket. It writes nothing but a marker, created exclusively, so it never races the
 * gateway's own writes; the gateway applies it before its next registry operation.
 * Returns `false` when a reset was already pending.
 */
export async function requestApprovalDeviceReset(options: { path: string }): Promise<boolean> {
  const marker = safeApprovalResetPath(options.path);
  const temporary = `${marker}.${randomBytes(8).toString('hex')}`;
  try {
    const handle = await open(temporary, 'wx', 0o644);
    try {
      await handle.writeFile(`${randomBytes(32).toString('hex')}\n`);
      await handle.chmod(0o644);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await link(temporary, marker);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    await rm(temporary, { force: true });
  }
  await syncDirectory(dirname(marker));
  return true;
}

/** Applies a pending host reset: the registry is cleared and the reset logged, keeping
 *  consumed IDs. Runs inside the queue, before any read that decides on trust. */
async function applyPendingReset(path: string, now: Date, safe?: string): Promise<void> {
  const marker = safeApprovalResetPath(path);
  let resetAt: string;
  let resetId: string;
  try {
    const request = await stat(marker, { bigint: true });
    const created = request.birthtimeNs > 0n ? request.birthtimeNs : request.mtimeNs;
    resetAt = new Date(Number(created / 1_000_000n)).toISOString();
    // Keep the marker identity in the format-1 log so the reset and its receipt
    // are committed together, including on filesystems with coarse timestamps.
    let nonce: string | undefined;
    if (request.isFile() && request.size === 65n) {
      const handle = await open(
        marker,
        constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
      );
      try {
        const bytes = Buffer.alloc(65);
        const { bytesRead } = await handle.read(bytes);
        const content = bytes.toString('ascii', 0, bytesRead);
        if (/^[a-f0-9]{64}\n$/u.test(content)) nonce = content.trimEnd();
      } finally {
        await handle.close();
      }
    }
    resetId =
      nonce ??
      createHash('sha256').update(`${request.dev}:${request.ino}:${created}`).digest('hex');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  let state: SafeApprovalState;
  try {
    state = await readStateOrEmptyAsIs(path, now, safe);
  } catch (error) {
    if (!(error instanceof SafeApprovalStateDamagedError)) throw error;
    if (
      (await protectedRegistryActive(path)) ||
      (await protectedStoreExists(path)) ||
      (await restorePending(path)) ||
      (await readStopPending(path)) !== undefined
    )
      throw error;
    // The reset is the host's deliberate start-over, also for a damaged file: keep that
    // file for inspection and begin a new log, which records the reset first.
    await rename(path, `${path}.damaged-${now.getTime()}-${randomBytes(4).toString('hex')}`);
    state = {
      format: 1,
      devices: [],
      consumed: [],
      log: { since: now.toISOString(), total: 0, entries: [] },
    };
  }
  const last = state.log.entries.at(-1);
  if (state.devices.length === 0 && last?.event === 'reset' && last.keyId === resetId) {
    await clearPendingMarker(marker);
    return;
  }
  const archiveAvailable = await archiveEvictedSecurityAlert(path, state.log);
  await writeState(path, {
    ...state,
    devices: [],
    consumed: state.consumed.filter((entry) => Date.parse(entry.expiresAt) > now.getTime()),
    log: withLog(state, { at: resetAt, event: 'reset', keyId: resetId }, archiveAvailable),
  });
  await clearPendingMarker(marker);
  console.warn(
    `verity-agent-gateway: approval devices reset on the host; ${String(state.devices.length)} device(s) removed`,
  );
}

/** The registry and log, after any pending host reset; empty before the first enrollment. */
export function listApprovalDevices(options: {
  path: string;
  safe?: string;
  now?: () => Date;
}): Promise<SafeApprovalState> {
  return serialized(options.path, () =>
    readStateOrEmpty(options.path, (options.now ?? (() => new Date()))(), options.safe),
  );
}

/** The registry and log as stored; `undefined` before the first enrollment. It does not
 *  apply a pending host reset: decide on trust only through the queued functions here. */
export async function readSafeApprovalState(
  path: string,
  safe?: string,
  allowExhausted = false,
): Promise<SafeApprovalState | undefined> {
  if (
    failedApprovalDirectories.has(dirname(path)) ||
    failedApprovalDirectories.has(protectionDirectory(path))
  ) {
    throw new SafeApprovalStateDamagedError();
  }
  const activationLinked = await protectedRegistryActive(path);
  const protectedDirectory = activationLinked || (await protectedStoreExists(path));
  if (await restorePending(path)) throw new SafeApprovalStateDamagedError();
  const statePath = protectedDirectory ? join(protectionDirectory(path), 'state.json') : path;
  const stopPending = await readStopPending(path);
  let raw: Buffer;
  try {
    raw = await readFile(statePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (stopPending !== undefined || protectedDirectory || (await protectedStoreExists(path)))
        throw new SafeApprovalStateDamagedError();
      return undefined;
    }
    throw error;
  }
  // A damaged file must not start over empty: that would reopen trust on first use.
  const parsed =
    raw.length > MAX_REGISTRY_FILE_BYTES
      ? undefined
      : stateSchema.safeParse(safeJson(raw.toString('utf8')));
  if (
    parsed?.success !== true ||
    (!allowExhausted && parsed.data.emergency?.capacityExhausted === true) ||
    (stopPending !== undefined &&
      stopPending.digest !== createHash('sha256').update(raw).digest('hex')) ||
    (raw.length > STATE_MAX_BYTES && serializeApprovalState(parsed.data) === undefined)
  ) {
    throw new SafeApprovalStateDamagedError();
  }
  if (
    protectedDirectory &&
    (parsed.data.protections === undefined ||
      parsed.data.safe === undefined ||
      (safe !== undefined && parsed.data.safe !== safe))
  ) {
    throw new SafeApprovalStateDamagedError();
  }
  if (stopPending !== undefined) {
    await syncRegistryDirectory(dirname(statePath));
    if (protectedDirectory && !activationLinked) await publishProtectionLink(path);
    await clearPendingMarker(stopPending.file);
  }
  return parsed.data;
}

function protectionDirectory(path: string): string {
  return `${path}.protection`;
}

async function restorePending(path: string): Promise<boolean> {
  try {
    await stat(pendingRestorePath(path));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function protectedStoreExists(path: string): Promise<boolean> {
  try {
    await stat(protectionDirectory(path));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function protectedRegistryActive(path: string): Promise<boolean> {
  try {
    const target = await readlink(path);
    if (target !== join(basename(protectionDirectory(path)), 'state.json')) {
      throw new SafeApprovalStateDamagedError();
    }
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EINVAL' || code === 'ENOENT') return false;
    throw error;
  }
}

type ProtectionEntry = z.infer<typeof protectionEntrySchema>;
type SecretIdentity = Pick<ProtectionEntry, 'projectId' | 'secretId'>;

export function secretProtection(state: SafeApprovalState, secret: SecretIdentity) {
  return state.protections?.find(
    (entry) => entry.projectId === secret.projectId && entry.secretId === secret.secretId,
  );
}

/** Read, authorize, and commit using the same queue as device enrollment and host reset. */
interface SafeApprovalTransaction<T> {
  result: T;
  approval?: DeviceSignedApproval;
  protection?: ProtectionEntry;
  emergency?: NonNullable<SafeApprovalState['emergency']>;
  afterCommit?: () => void | Promise<void>;
  stopCommit?: true;
  verifyOnly?: boolean;
  retry?: boolean;
  beforeCommit?: () => void | Promise<void>;
  /** A `dev-server` approval may start again: the protection revisions of its secrets. */
  reuse?: readonly (string | null)[];
  /** Only for a decoy the Safe created itself: a new canary may be stored unsigned. */
  unsignedDecoy?: true;
}

export function transactSafeApproval<T>(
  path: string,
  safe: string,
  prepare: (
    state: SafeApprovalState,
  ) => SafeApprovalTransaction<T> | Promise<SafeApprovalTransaction<T>>,
  allowExhausted = false,
): Promise<T> {
  return serialized(path, async () => {
    const state = await readStateOrEmpty(path, new Date(), safe, allowExhausted);
    const {
      result,
      approval,
      protection,
      emergency,
      verifyOnly,
      retry,
      beforeCommit,
      afterCommit,
      stopCommit,
      reuse,
      unsignedDecoy,
    } = await prepare(state);
    if (approval === undefined && emergency === undefined && protection === undefined)
      return result;
    if (
      approval === undefined &&
      protection !== undefined &&
      (unsignedDecoy !== true ||
        protection.protection !== 'canary' ||
        (state.protections ?? []).some(
          (entry) =>
            entry.projectId === protection.projectId && entry.secretId === protection.secretId,
        ))
    ) {
      // Unsigned, the Safe only marks a decoy it created itself (ADR 0038): that takes no
      // capability away from any real secret. Every other change needs a device.
      throw new SafeApprovalRefusedError('approval-required');
    }
    const now = new Date();
    if (approval !== undefined && retry === true) {
      // Only a matching stored import receipt can request this path. The device,
      // and signature are still checked. An expired receipt only returns the original
      // encrypted response, so the Server can recover a failed persistence attempt.
      if (approval.statement.safe !== safe) throw new SafeApprovalRefusedError('wrong-safe');
      verifyRegisteredSignature(state, approval);
      return result;
    }
    if (approval !== undefined) verifyRegisteredApproval(state, approval, { safe, now, reuse });
    if (verifyOnly === true) return result;
    const consumed =
      approval === undefined ? state.consumed : consume(state, [approval.statement], now, reuse);
    const protections =
      protection === undefined
        ? emergency === undefined
          ? state.protections
          : (state.protections ?? [])
        : [
            ...(state.protections ?? []).filter(
              (entry) =>
                entry.projectId !== protection.projectId || entry.secretId !== protection.secretId,
            ),
            ...(protection.protection === 'none' ? [] : [protection]),
          ];
    if (
      emergency !== undefined &&
      emergency.capacityExhausted !== true &&
      emergencyStateBytes(emergency) > EMERGENCY_STATE_MAX_BYTES
    ) {
      // Retained stop numbers cannot be evicted safely. Reserve a small, durable
      // fail-closed record rather than allow use when another stop cannot fit.
      const last = state.emergency ?? { stops: [], recent: [], pending: [], total: 0 };
      await commitStop(path, {
        ...state,
        protections,
        safe,
        emergency: { ...last, capacityExhausted: true },
      });
      throw new SafeApprovalStateDamagedError();
    }
    await beforeCommit?.();
    const persist = stopCommit === true ? commitStop : writeState;
    await persist(path, {
      ...state,
      consumed,
      emergency: emergency ?? state.emergency,
      protections,
      safe: protections === undefined ? undefined : safe,
    });
    await afterCommit?.();
    return result;
  });
}

async function readStateOrEmpty(
  path: string,
  now: Date,
  safe?: string,
  allowExhausted = false,
): Promise<SafeApprovalState> {
  if (!allowExhausted) await applyPendingReset(path, now, safe);
  return await readStateOrEmptyAsIs(path, now, safe, allowExhausted);
}

async function readStateOrEmptyAsIs(
  path: string,
  now: Date,
  safe?: string,
  allowExhausted = false,
): Promise<SafeApprovalState> {
  return (
    (await readSafeApprovalState(path, safe, allowExhausted)) ?? {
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

function stopPendingPath(path: string): string {
  return `${path}.stop-pending`;
}

function protectedStopPendingPath(path: string): string {
  return join(protectionDirectory(path), 'stop-pending');
}

async function readStopPending(
  path: string,
): Promise<{ file: string; digest: string } | undefined> {
  const markers = [];
  for (const file of [stopPendingPath(path), protectedStopPendingPath(path)]) {
    try {
      markers.push({ file, digest: await readFile(file, 'utf8') });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (markers.length > 1) throw new SafeApprovalStateDamagedError();
  return markers[0];
}

async function clearPendingMarker(file: string): Promise<void> {
  await rm(file, { force: true });
  await syncRegistryDirectory(dirname(file));
}

async function commitStop(path: string, state: SafeApprovalState): Promise<void> {
  try {
    const text = serializeApprovalState(stateSchema.parse(state));
    if (text === undefined) throw new SafeApprovalRefusedError('busy');
    const digest = createHash('sha256').update(text).digest('hex');
    let marker = stopPendingPath(path);
    try {
      await writeStateFile(marker, digest, syncDirectory);
    } catch (error) {
      const pending = await readStopPending(path);
      if (pending !== undefined) {
        if (pending.digest !== digest) throw error;
        marker = pending.file;
        await syncDirectory(dirname(marker));
      } else {
        // A writable protected registry can still preserve the stop intent
        // when its parent is read-only. Its activation link is already durable.
        if (!(await protectedRegistryActive(path))) throw error;
        marker = protectedStopPendingPath(path);
        await writeStateFile(marker, digest, syncDirectory);
      }
    }
    await writeState(path, state);
    await clearPendingMarker(marker);
  } catch {
    // Includes failures before rename and cases where storage could not even
    // persist the pending marker. No delivery in this process may trust old state.
    failedApprovalDirectories.add(dirname(path));
    throw new SafeApprovalStateDamagedError();
  }
}

function emergencyStateBytes(emergency: NonNullable<SafeApprovalState['emergency']>): number {
  return Buffer.byteLength(JSON.stringify(emergency));
}

function serializeApprovalState(state: SafeApprovalState): string | undefined {
  const { emergency, ...approval } = state;
  const approvalJson = JSON.stringify(approval);
  if (Buffer.byteLength(approvalJson) >= STATE_MAX_BYTES) return undefined;
  if (emergency === undefined) return `${approvalJson}\n`;
  const emergencyJson = JSON.stringify(emergency);
  // Device activity and the growing protection registry cannot spend stop-state capacity.
  const reserve = emergency.capacityExhausted === true ? 32 : 0;
  if (Buffer.byteLength(emergencyJson) > EMERGENCY_STATE_MAX_BYTES + reserve) return undefined;
  return `${approvalJson.slice(0, -1)},"emergency":${emergencyJson}}\n`;
}

async function writeState(path: string, state: SafeApprovalState): Promise<void> {
  const text = serializeApprovalState(stateSchema.parse(state));
  if (text === undefined) throw new SafeApprovalRefusedError('busy');
  if (state.protections === undefined) {
    await writeStateFile(path, text);
    return;
  }
  const directory = protectionDirectory(path);
  const target = join(directory, 'state.json');
  if (await protectedRegistryActive(path)) {
    await writeStateFile(target, text);
    return;
  }
  if (await protectedStoreExists(path)) {
    await publishProtectionLink(path);
    await writeStateFile(target, text);
    return;
  }
  // Prepare the protected store first. The atomic replacement of the legacy registry
  // with a link completes activation. A staged state found on restart takes precedence
  // over the legacy file, and a dangling link fails closed if the directory is lost.
  const staging = join(dirname(path), `.safe-protection-state-${randomBytes(8).toString('hex')}`);
  await mkdir(staging, { mode: 0o700 });
  let published = false;
  try {
    await writeStateFile(join(staging, 'state.json'), text);
    await rename(staging, directory);
    published = true;
    await syncRegistryDirectory(dirname(directory));
    await publishProtectionLink(path);
  } catch (error) {
    if (published && !(await protectedRegistryActive(path))) {
      await rm(directory, { recursive: true, force: true });
    }
    throw error;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function publishProtectionLink(path: string): Promise<void> {
  const activation = join(dirname(path), `.safe-protection-${randomBytes(8).toString('hex')}`);
  try {
    await symlink(join(basename(protectionDirectory(path)), 'state.json'), activation);
    await rename(activation, path);
  } catch (error) {
    await unlink(activation).catch(() => undefined);
    throw error;
  }
  await syncRegistryDirectory(dirname(path));
}

export async function writeStateFile(
  path: string,
  text: string,
  syncParent = syncRegistryDirectory,
): Promise<void> {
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
  // The change is on disk once renamed; failing here would report it as not made.
  await syncParent(dirname(path));
}

export async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close().catch(() => undefined);
  }
}

async function syncRegistryDirectory(path: string): Promise<void> {
  try {
    await syncDirectory(path);
  } catch (error) {
    // The rename may be visible but not durable. Fail closed for this process,
    // including live placeholder lookups, until the state can be checked on restart.
    failedApprovalDirectories.add(path);
    throw error;
  }
}

const listFrameSchema = z
  .object({
    type: z.literal('approval-devices'),
    includeSecurityAlerts: z.literal(true).optional(),
  })
  .strict();
const enrollFrameSchema = z
  .object({ type: z.literal('approval-device-enroll'), enrollment: approvalDeviceEnrollmentSchema })
  .strict();
const removeFrameSchema = z
  .object({
    type: z.literal('approval-device-remove'),
    approval: deviceSignedApprovalSchema,
    expectedSignerPersonId: secretContractIdSchema.optional(),
  })
  .strict();
export const approvalDevicesFrameSchema = z
  .object({
    type: z.literal('approval-devices'),
    devices: z.array(registeredApprovalDeviceSchema).max(SAFE_APPROVAL_DEVICES_MAX),
    log: z.array(logEntrySchema).max(SAFE_APPROVAL_LOG_LIMIT),
    securityAlerts: z
      .array(logEntrySchema)
      .max(2 * SAFE_APPROVAL_LOG_LIMIT)
      .optional(),
    securityAlertsIncomplete: z.literal(true).optional(),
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
  const list = listFrameSchema.safeParse(frame);
  if (list.success) {
    const state = await listApprovalDevices({
      path,
      safe,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    const securityAlerts =
      list.data.includeSecurityAlerts === true
        ? await readSecurityAlertHistory(path).then(
            (history) => ({
              securityAlerts: mergeSecurityAlerts([...history, ...state.log.entries]),
            }),
            () => {
              console.warn('verity-agent-gateway: could not read archived Safe approval alerts');
              return {
                securityAlerts: mergeSecurityAlerts(state.log.entries),
                securityAlertsIncomplete: true as const,
              };
            },
          )
        : {};
    return {
      type: 'approval-devices',
      devices: list.data.includeSecurityAlerts === true ? [] : state.devices,
      log:
        list.data.includeSecurityAlerts === true
          ? []
          : state.log.entries.map((entry) =>
              entry.event === 'reset' ? { at: entry.at, event: entry.event } : entry,
            ),
      ...securityAlerts,
      total: state.log.total,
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
      expectedSignerPersonId: remove.data.expectedSignerPersonId,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    return { type: 'approval-device-removed', keyId } satisfies z.infer<
      typeof approvalDeviceRemovedFrameSchema
    >;
  }
  // A known frame with a payload the contract refuses reads as malformed, as it does when
  // the same input reaches the registry directly; only an unknown type is the wrong kind.
  const known = ['approval-devices', 'approval-device-enroll', 'approval-device-remove'];
  throw new SafeApprovalRefusedError(known.includes(type) ? 'malformed' : 'wrong-kind');
}

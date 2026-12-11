import {
  answerEmergencyFrame,
  createEmergencyUseFences,
  type ApprovalContext,
  assertEmergencyUse,
  requiresEmergencyState,
} from './secret-safe-emergency.js';
import { createConnection, createServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';

import {
  base64Schema,
  deviceSignedApprovalSchema,
  trustedCliRequestSchema,
  safeHybridImportKeyAnswerSchema,
  safeHybridImportKeyRequestSchema,
  safeImportBindingSchema,
  safeImportEnvelopeSchema,
  safeKeyOwnerSchema,
  secretContractIdSchema,
  type SecretPlaceholderIssue,
  type SecretPlaceholderIssued,
  type SecretPlaceholderRenew,
  type SecretPlaceholderRevoke,
  type SafeHybridImportKeyAnswer,
  type SafeImportBinding,
  type SafeImportEnvelope,
  type SafeImportKey,
  type SafeKeyOwner,
  SAFE_DEVICE_APPROVAL_OPERATION,
  SAFE_SECRET_PROTECTION_OPERATION,
  SAFE_EMERGENCY_STOP_OPERATION,
  type DeviceSignedApproval,
} from '@verity/secret-contracts';
import { z } from 'zod';
import {
  cliReleaseAnswerSchema,
  cliReleaseFrameSchema,
  releaseCliDeliveries,
  type SafeCliDelivery,
} from './secret-safe-cli-release.js';
import {
  answerSecretProtection,
  commitProtectedImport,
  protectionAnswerSchema,
  createCliApprovalFence,
  assertLegacyUse,
  assertResealAllowed,
  authorizeHttp,
} from './secret-safe-protection.js';
import { deliveryFrame, protectionRequiredFrameSchema } from './secret-safe-delivery-frame.js';
import {
  builtinSecretSchema,
  builtinSourceSchema,
  dopplerSourceSchema,
  secretSourceSchema,
  wrappedOwnerKeySchema,
  type BuiltinSecretSource,
  type DopplerSecretSource,
  type SecretHttpSource,
  type SecretReleaseSource,
} from './secret-safe-source.js';
export type {
  BuiltinSecretSource,
  DopplerSecretSource,
  SecretHttpSource,
  SecretReleaseSource,
} from './secret-safe-source.js';

import { isBackupRecipient } from './backup-recipient.js';
import { BrokeredJwtError } from './brokered-jwt.js';
import { closeUnixServer, listenUnix, prepareControlSocketPath } from './control-socket.js';
import {
  DOPPLER_SECRET_RESOLUTION_PHASES,
  DopplerSecretResolutionError,
  resolveDopplerProjectSecret,
} from './doppler-secret-download.js';
import {
  createNodeRestrictedHttpJsonTransport,
  createRestrictedHttpJsonConnector,
  restrictedHttpRequestHash,
  RestrictedHttpJsonRejectedError,
  type RestrictedHttpJsonResult,
  type RestrictedHttpJsonTransport,
} from './restricted-http-json-connector.js';
import {
  SafeKeyringError,
  type SafeKeyring,
  type SealedValue,
  type WrappedOwnerKey,
} from './safe-keyring.js';
import {
  SafeKeyEscrowRefusedError,
  escrowSafeMasterKey,
  recipientFingerprint,
  type SafeKeyEscrow,
} from './safe-key-escrow.js';
import {
  SAFE_APPROVAL_REFUSALS,
  SafeApprovalRefusedError,
  SafeApprovalStateDamagedError,
  answerApprovalDeviceFrame,
  safeApprovalFingerprint,
  listApprovalDevices,
} from './safe-approval-devices.js';
import {
  SafeReleaseLogDamagedError,
  recordSafeRelease,
  recordSafeReleases,
} from './safe-release-log.js';
import type { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';
import {
  SecretPlaceholderRefusedError,
  answerPlaceholderFrame,
  placeholderFrameSchema,
  placeholderRevokedFrameSchema,
} from './secret-placeholder-socket.js';

/**
 * Brokered HTTP delivery in the Safe service (ADR 0034, rollout step 2).
 *
 * The Server sends one `use-http` frame: the request, the project, and for every secret
 * reference the Doppler config and the person's decrypted Doppler token. The Safe fetches
 * the values, builds the credential header or signs the JWT, and resolves the destination.
 * Only once every address passed the internal-address check does it send `ready`. The
 * Server then commits the one-time approval and rechecks the session's authority, and
 * answers `proceed` or `refuse`. The Safe connects to the checked addresses, redacts the
 * response and returns it. Closing the connection at any point aborts the request.
 *
 * The approval stays in the Server, so a Doppler or DNS failure still leaves it unused,
 * and a retired session still stops a request in flight. The secret values never reach
 * the Server on this path.
 *
 * The same socket serves two more dialogues. `release` fetches one value for the trusted
 * CLI and managed dev servers, whose values have to pass through the Server into the
 * sandbox; Doppler failures come back with their phase, so the agent still learns why.
 * `status` lists the operations this Safe offers, so a Server can refuse clearly instead
 * of sending work to a gateway from an older release.
 *
 * Built-in storage (ADR 0035) adds `public-key`, which returns the import key the app
 * encrypts new values for, and `import`, which opens such a value and returns it sealed
 * under its owner's data key. `reseal` re-encrypts a stored value for the next version
 * and owner. Both `use-http` and `release` accept built-in sources
 * beside Doppler ones: the stored ciphertext and its wrapped owner key, which only this
 * process can open. A Safe without a usable master key offers none of these.
 *
 * The socket lives next to the gateway control socket, on the volume only the two
 * containers mount. Each connection is independent, so a slow upstream cannot hold up
 * gateway configuration, which is serialized on the control socket.
 */

export const SECRET_HTTP_SOCKET_NAME = 'secret-http.sock';
const FRAME_BYTES = 1024 * 1024;
const REQUEST_FRAME_TIMEOUT_MS = 5_000;
/** Covers three Doppler attempts, the DNS answer, the approval and the 15 s upstream call. */
const CLIENT_TIMEOUT_MS = 120_000;
const MAX_CONNECTIONS = 32;
/**
 * Every Doppler download of one connection shares this budget: a JWT can read four values,
 * each allowed three 15 s attempts, which alone would outlast the Server's wait. The budget
 * starts at connect and still covers one download's full retry schedule (about 46 s). With
 * the 30 s decision window and the 15 s upstream call it stays inside the Server's 120 s,
 * so the Safe ends a slow Doppler itself before the Server gives up: as a Doppler timeout on
 * `release`, and as a rejection on brokered HTTP, which reports every resolution failure so.
 */
const RESOLUTION_BUDGET_MS = 60_000;
/** How long the Safe holds a built credential while the Server commits the approval. */
const DECISION_TIMEOUT_MS = 30_000;
const JWT_MESSAGE = /^[A-Za-z0-9 _.,:;()'`/-]{1,300}$/u;
/** A released value, base64-encoded, stays well inside one frame. */
const RELEASE_VALUE_BYTES = 512 * 1024;
const PROJECT_CONFIGURATION = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}@v[1-9]\d{0,15}$/u;

/** What every Safe offers; a Server checks the operation it needs before decrypting anything. */
const SECRET_SAFE_OPERATIONS = ['use-http', 'release'] as const;
/** What a Safe with a usable master key offers in addition (ADR 0035). */
const BUILTIN_SAFE_OPERATIONS = [
  'builtin',
  'public-key',
  'hybrid-key',
  'import',
  'reseal',
  'escrow',
] as const;
/** What a Safe with built-in storage and an approval registry offers (ADR 0038). */
const DEVICE_APPROVAL_SAFE_OPERATION = SAFE_DEVICE_APPROVAL_OPERATION;
/** What a Safe whose placeholder gateway runs offers in addition (ADR 0036). */
const PLACEHOLDER_SAFE_OPERATION = 'placeholder';
export type SecretSafeOperation =
  | (typeof SECRET_SAFE_OPERATIONS)[number]
  | (typeof BUILTIN_SAFE_OPERATIONS)[number]
  | typeof PLACEHOLDER_SAFE_OPERATION
  | typeof DEVICE_APPROVAL_SAFE_OPERATION
  | 'protected-delivery'
  | typeof SAFE_SECRET_PROTECTION_OPERATION
  | typeof SAFE_EMERGENCY_STOP_OPERATION;

/** The Safe's fixed limits; the Server cannot widen them. */
const PROFILE = {
  timeoutMs: 15_000,
  maxRequestBytes: 65_536,
  maxResponseBytes: 65_536,
} as const;

/** The socket path of brokered HTTP delivery, beside the gateway control socket. */
export function secretHttpSocketPath(controlSocketPath: string): string {
  return join(dirname(controlSocketPath), SECRET_HTTP_SOCKET_NAME);
}

const useHttpFrameSchema = z
  .object({
    type: z.literal('use-http'),
    version: z.literal(1),
    projectId: secretContractIdSchema,
    request: z.unknown(),
    secrets: z.array(secretSourceSchema).min(1).max(8),
    approval: deviceSignedApprovalSchema.optional(),
  })
  .strict();
const statusRequestSchema = z.object({ type: z.literal('status') }).strict();
const statusFrameSchema = z
  .object({
    type: z.literal('status'),
    operations: z.array(z.string().max(64)).max(32),
    available: z.literal(false).optional(),
  })
  .strict();
const releaseFrameSchema = z
  .object({
    type: z.literal('release'),
    version: z.literal(1),
    projectId: secretContractIdSchema,
    source: z.union([
      dopplerSourceSchema.omit({ reference: true }),
      builtinSourceSchema.omit({ reference: true }),
    ]),
  })
  .strict();
const publicKeyRequestSchema = z.object({ type: z.literal('public-key') }).strict();
const publicKeyFrameSchema = z
  .object({
    type: z.literal('public-key'),
    key: z.object({ keyId: secretContractIdSchema, publicKey: base64Schema.length(44) }).strict(),
  })
  .strict();
const hybridKeyRequestSchema = safeHybridImportKeyRequestSchema
  .extend({ type: z.literal('hybrid-key') })
  .strict();
const hybridKeyFrameSchema = safeHybridImportKeyAnswerSchema
  .extend({ type: z.literal('hybrid-key') })
  .strict();
const importFrameSchema = z
  .object({
    type: z.literal('import'),
    version: z.literal(1),
    binding: safeImportBindingSchema,
    envelope: safeImportEnvelopeSchema,
    approval: deviceSignedApprovalSchema.optional(),
    /** Omitted for an owner without a data key yet: the Safe creates one. */
    ownerKey: wrappedOwnerKeySchema.optional(),
  })
  .strict();
const importedFrameSchema = z
  .object({
    type: z.literal('imported'),
    ownerKey: wrappedOwnerKeySchema,
    keyId: secretContractIdSchema,
    nonce: base64Schema.length(16),
    ciphertext: base64Schema.min(1).max(90_000),
  })
  .strict();
const resealFrameSchema = z
  .object({
    type: z.literal('reseal'),
    version: z.literal(1),
    secret: builtinSecretSchema,
    ownerKey: wrappedOwnerKeySchema,
    nextOwner: safeKeyOwnerSchema,
    nextOwnerKey: wrappedOwnerKeySchema.optional(),
  })
  .strict()
  .refine(
    ({ secret, nextOwner }) =>
      secret.version < Number.MAX_SAFE_INTEGER &&
      (nextOwner.kind !== 'project' || nextOwner.projectId === secret.projectId),
  );
const resealedFrameSchema = importedFrameSchema.extend({ type: z.literal('resealed') });
const escrowFrameSchema = z
  .object({
    type: z.literal('escrow'),
    version: z.literal(1),
    recipient: z.string().refine(isBackupRecipient),
    keyGeneration: z.number().int().min(1).max(999_999_999),
  })
  .strict();
/** An `age` file of a 32-byte key for one X25519 recipient is a few hundred bytes. */
const ESCROW_ENVELOPE_MAX_BASE64 = 4096;
const escrowedFrameSchema = z
  .object({
    type: z.literal('escrowed'),
    reason: z.enum(['initial', 'unchanged', 'replacement']),
    masterKeyId: z.string().regex(/^msk_[0-9a-f]{16}$/),
    keyGeneration: z.number().int().min(1).max(999_999_999),
    recipientFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    envelope: z.base64().min(1).max(ESCROW_ENVELOPE_MAX_BASE64),
  })
  .strict();
const valueFrameSchema = z
  .object({
    type: z.literal('value'),
    value: z
      .base64()
      .min(1)
      .max(Math.ceil(RELEASE_VALUE_BYTES / 3) * 4),
  })
  .strict();
const readyFrameSchema = z
  .object({ type: z.literal('ready'), requestHash: z.string().regex(/^[0-9a-f]{64}$/u) })
  .strict();
const decisionFrameSchema = z.object({ type: z.enum(['proceed', 'refuse']) }).strict();
const resultFrameSchema = z
  .object({
    type: z.literal('result'),
    status: z.number().int().min(100).max(599),
    body: z.unknown(),
    truncated: z.literal(true).optional(),
    note: z.enum(['body withheld (undecodable)', 'body withheld (truncated)']).optional(),
  })
  .strict();
const errorFrameSchema = z
  .object({
    type: z.literal('error'),
    kind: z.enum(['rejected', 'jwt', 'doppler', 'escrow-refused', 'approval-refused']),
    reason: z.enum(SAFE_APPROVAL_REFUSALS).optional(),
    message: z.string().regex(JWT_MESSAGE).optional(),
    phase: z.enum(DOPPLER_SECRET_RESOLUTION_PHASES).optional(),
    httpStatus: z.number().int().min(100).max(599).optional(),
    projectConfiguration: z.string().regex(PROJECT_CONFIGURATION).optional(),
  })
  .strict();

/** `signal` fires when the connection's resolution budget runs out or the Server leaves. */
type SafeSecretResolver = (
  source: Omit<DopplerSecretSource, 'reference'> & { projectId: string },
  signal: AbortSignal,
) => Promise<Uint8Array>;

/**
 * The Safe service cannot be reached on its socket: the gateway container is down, or it
 * predates brokered HTTP delivery. The Server never falls back to resolving values itself.
 */
export class SecretSafeUnavailableError extends DopplerSecretResolutionError {
  constructor() {
    super(
      'Secret resolution failed during Secret Safe connection. No secret value was exposed.',
      'Secret Safe connection',
    );
    this.name = 'SecretSafeUnavailableError';
  }
}

/**
 * The Safe answers, but does not offer the operation: its gateway container is from an
 * older release than the Server. Reported like an unreachable Safe, so nothing falls back.
 */
export class SecretSafeOutdatedError extends SecretSafeUnavailableError {
  constructor(readonly operation: SecretSafeOperation) {
    super();
    this.name = 'SecretSafeOutdatedError';
  }
}

/** Reads consecutive newline-delimited JSON frames from one socket. */
function frameReader(socket: Socket): { next(): Promise<unknown> } {
  let buffered = Buffer.alloc(0);
  let ended: Error | undefined;
  let waiting: { resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined;
  const settle = (): void => {
    if (waiting === undefined) return;
    const newline = buffered.indexOf(0x0a);
    if (newline >= 0) {
      const frame = buffered.subarray(0, newline).toString('utf8');
      buffered = buffered.subarray(newline + 1);
      const { resolve, reject } = waiting;
      waiting = undefined;
      try {
        resolve(JSON.parse(frame) as unknown);
      } catch {
        reject(new RestrictedHttpJsonRejectedError());
      }
      return;
    }
    if (ended !== undefined) {
      const { reject } = waiting;
      waiting = undefined;
      reject(ended);
    }
  };
  socket.on('data', (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    if (buffered.length > FRAME_BYTES) {
      ended = new RestrictedHttpJsonRejectedError();
      socket.destroy();
    }
    settle();
  });
  const end = (): void => {
    ended ??= new RestrictedHttpJsonRejectedError();
    settle();
  };
  socket.once('end', end);
  socket.once('close', end);
  socket.on('error', end);
  return {
    next: () =>
      new Promise((resolve, reject) => {
        waiting = { resolve, reject };
        settle();
      }),
  };
}

function writeFrame(socket: Socket, value: unknown, last = false): void {
  if (socket.destroyed || socket.writableEnded) return;
  const line = `${JSON.stringify(value)}\n`;
  if (last) socket.end(line);
  else socket.write(line);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new RestrictedHttpJsonRejectedError()), timeoutMs);
      timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

export interface SecretHttpServer {
  close(): Promise<void>;
}

/** The Safe side: serves `use-http` dialogues on a `0600` Unix socket. */
export async function startSecretHttpServer(options: {
  socketPath: string;
  /** Test seam; production fetches from Doppler. */
  resolveSecret?: SafeSecretResolver;
  /** Test seam; production uses the guarded HTTPS transport. */
  transport?: RestrictedHttpJsonTransport;
  /** Test seam for the shared Doppler budget of one connection. */
  resolutionBudgetMs?: number;
  /** Built-in storage; without it the Safe offers only Doppler sources. */
  keyring?: SafeKeyring | undefined;
  /** Where the Safe pins its escrow recipient; required for `escrow`. */
  escrowPinPath?: string | undefined;
  /** Where the Safe records plaintext releases of built-in values; without it it releases none. */
  releaseLogPath?: string | undefined;
  /** The approval device registry (ADR 0038); without it, or without built-in storage, the
   *  Safe offers no `device-approval`. */
  approvalStatePath?: string | undefined;
  /** The live placeholders while the placeholder gateway listens; without them the Safe
   *  issues none and does not offer the `placeholder` operation. */
  placeholders?: (() => SecretPlaceholderRegistry | undefined) | undefined;
  /** The project of an egress peer, from the gateway's bindings; required to issue. */
  placeholderPeerProject?: ((fingerprint: string) => string | undefined) | undefined;
}): Promise<SecretHttpServer> {
  const resolutionBudgetMs = options.resolutionBudgetMs ?? RESOLUTION_BUDGET_MS;
  const resolveSecret: SafeSecretResolver =
    options.resolveSecret ??
    ((source, signal) =>
      resolveDopplerProjectSecret({
        projectId: source.projectId,
        dopplerProject: source.dopplerProject,
        dopplerConfig: source.dopplerConfig,
        secretName: source.secretName,
        token: Buffer.from(source.token, 'utf8'),
        signal,
      }));
  const transport = options.transport ?? createNodeRestrictedHttpJsonTransport();
  await prepareControlSocketPath({
    socketPath: options.socketPath,
    label: 'Secret HTTP',
    probe: { type: 'status' },
  });
  const sockets = new Set<Socket>();
  const stopFences = createEmergencyUseFences();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    void serveConnection(socket, {
      resolveSecret,
      transport,
      resolutionBudgetMs,
      keyring: options.keyring,
      escrowPinPath: options.escrowPinPath,
      releaseLogPath: options.releaseLogPath,
      approvalStatePath: options.approvalStatePath,
      stopFence: stopFences.capture(),
      placeholders: options.placeholders,
      placeholderPeerProject: options.placeholderPeerProject,
    });
  });
  server.maxConnections = MAX_CONNECTIONS;
  await listenUnix(server, options.socketPath);
  return {
    async close(): Promise<void> {
      const closed = closeUnixServer(server);
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}

/** The error frame for a failure; only validated, value-free fields leave the Safe. */
function errorFrame(error: unknown): z.infer<typeof errorFrameSchema> {
  if (error instanceof BrokeredJwtError && JWT_MESSAGE.test(error.message)) {
    return { type: 'error', kind: 'jwt', message: error.message };
  }
  if (error instanceof SafeKeyEscrowRefusedError) return { type: 'error', kind: 'escrow-refused' };
  if (error instanceof SafeApprovalRefusedError) {
    return { type: 'error', kind: 'approval-refused', reason: error.reason };
  }
  // The registry file needs the host reset of ADR 0038; the Server can say so.
  if (error instanceof SafeApprovalStateDamagedError) {
    return { type: 'error', kind: 'approval-refused', reason: 'damaged' };
  }
  if (error instanceof DopplerSecretResolutionError) {
    const frame = errorFrameSchema.safeParse({
      type: 'error',
      kind: 'doppler',
      phase: error.phase,
      httpStatus: error.httpStatus,
      projectConfiguration: error.projectConfiguration,
    });
    if (frame.success) return frame.data;
  }
  return { type: 'error', kind: 'rejected' };
}

interface ConnectionContext extends ApprovalContext {
  resolveSecret: SafeSecretResolver;
  transport: RestrictedHttpJsonTransport;
  resolutionBudgetMs: number;
  keyring: SafeKeyring | undefined;
  escrowPinPath: string | undefined;
  releaseLogPath: string | undefined;
  approvalStatePath: string | undefined;
  placeholders: (() => SecretPlaceholderRegistry | undefined) | undefined;
  placeholderPeerProject: ((fingerprint: string) => string | undefined) | undefined;
}

/**
 * One value from its source: opened here for a built-in secret, fetched from Doppler
 * otherwise. A built-in secret's project may differ from the request's: a secret made
 * available in further projects is used there (ADR 0035). Which projects may use it is
 * the Server's decision, as membership and approvals are; the Safe only guarantees that
 * the ciphertext opens as the secret it was stored as.
 */
function resolveSource(
  context: ConnectionContext,
  source: SecretReleaseSource,
  projectId: string,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (!('storage' in source)) return context.resolveSecret({ ...source, projectId }, signal);
  const { keyring } = context;
  if (keyring === undefined) return Promise.reject(new RestrictedHttpJsonRejectedError());
  try {
    return Promise.resolve(keyring.openValue(source.secret, source.ownerKey));
  } catch {
    return Promise.reject(new RestrictedHttpJsonRejectedError());
  }
}

async function serveRelease(
  socket: Socket,
  frame: z.infer<typeof releaseFrameSchema>,
  context: ConnectionContext,
  resolution: AbortSignal,
): Promise<void> {
  let value: Uint8Array | undefined;
  try {
    const check = () =>
      'storage' in frame.source
        ? assertLegacyUse(context, frame.source.secret, frame.projectId)
        : assertEmergencyUse(context, frame.projectId, []);
    await check();
    value = await resolveSource(context, frame.source, frame.projectId, resolution);
    if (value.length === 0 || value.length > RELEASE_VALUE_BYTES) {
      throw new RestrictedHttpJsonRejectedError();
    }
    if ('storage' in frame.source) {
      await logRelease(context, [frame.source.secret], frame.projectId);
    }
    await check();
    // A view, not `Buffer.from(value)`: a copy could land in Node's shared pool, where
    // the wipe below would not reach it.
    const view = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    writeFrame(socket, { type: 'value', value: view.toString('base64') }, true);
  } finally {
    value?.fill(0);
  }
}

/**
 * Records a built-in release before the value leaves the Safe (ADR 0035). Doppler values
 * are not recorded: the Server holds the token that reads them, so a log here would not
 * stand between a compromised Server and the value.
 */
async function logRelease(
  context: ConnectionContext,
  secrets: readonly BuiltinSecretSource['secret'][],
  usedInProjectId: string,
): Promise<void> {
  const first = secrets[0];
  if (first === undefined) return;
  if (context.releaseLogPath === undefined) {
    console.error(
      `verity-agent-gateway: refused to release built-in secret ${JSON.stringify(first.id)}; the Safe has no release log`,
    );
    throw new RestrictedHttpJsonRejectedError();
  }
  try {
    const releases = secrets.map((secret) => ({
      secretId: secret.id,
      projectId: secret.projectId,
      usedInProjectId,
      name: secret.name,
      version: secret.version,
    }));
    if (releases.length === 1) await recordSafeRelease(context.releaseLogPath, releases[0]!);
    else await recordSafeReleases(context.releaseLogPath, releases);
  } catch (error) {
    const reason =
      error instanceof SafeReleaseLogDamagedError
        ? 'the log is damaged'
        : error instanceof z.ZodError
          ? 'entry rejected'
          : ((error as NodeJS.ErrnoException).code ?? 'write failed');
    console.error(
      `verity-agent-gateway: refused to release built-in secret ${JSON.stringify(first.id)}; the release log at ${context.releaseLogPath} could not be written (${reason})`,
    );
    throw new RestrictedHttpJsonRejectedError();
  }
  // A second record in the container log. The Server names these fields, so they are
  // quoted: a line break in one must not forge a log line of its own.
  for (const secret of secrets) {
    console.warn(
      `verity-agent-gateway: recorded plaintext release for built-in secret ${JSON.stringify(secret.id)} (project ${JSON.stringify(secret.projectId)}, version ${String(secret.version)}) in project ${JSON.stringify(usedInProjectId)}`,
    );
  }
}

/**
 * Version 1 imports opened since this Safe started. Apps from before ADR 0037 still send
 * them; the count in the log shows when they have gone and version 1 can be retired.
 */
let classicImports = 0;

/** Opens an imported value and seals it under its owner's data key, creating that key if needed. */
async function serveImport(
  socket: Socket,
  frame: z.infer<typeof importFrameSchema>,
  keyring: SafeKeyring,
  context: ConnectionContext,
): Promise<void> {
  const ownerKey = frame.ownerKey ?? keyring.createOwnerKey(frame.binding.owner);
  const value = keyring.openImport(frame.binding, frame.envelope);
  if (frame.envelope.version === 1) {
    classicImports += 1;
    console.warn(
      `verity-agent-gateway: accepted a version 1 (X25519-only) secret import from an app without hybrid support; ${String(classicImports)} since start`,
    );
  }
  try {
    const identity = {
      id: frame.binding.secretId,
      projectId: frame.binding.projectId,
      name: frame.binding.name,
      owner: frame.binding.owner,
      version: frame.binding.version,
    };
    const sealed = keyring.sealValue(value, identity, ownerKey);
    const committed = await commitProtectedImport(
      context,
      frame,
      { ownerKey, sealed },
      (key, nonce) => keyring.sealValue(value, identity, key, nonce),
    );
    if (frame.approval !== undefined && committed.recovered !== true) {
      context
        .placeholders?.()
        ?.revokeSecret({ id: frame.binding.secretId, projectId: frame.binding.projectId });
    }
    writeFrame(
      socket,
      { type: 'imported', ownerKey: committed.ownerKey, ...committed.sealed },
      true,
    );
  } finally {
    value.fill(0);
  }
}

/** Rebind a stored value to the next version, keeping plaintext inside the Safe. */
function serveReseal(
  socket: Socket,
  frame: z.infer<typeof resealFrameSchema>,
  keyring: SafeKeyring,
): void {
  const { secret, ownerKey, nextOwner, nextOwnerKey } = frame;
  const sameOwner =
    secret.owner.kind === 'project'
      ? nextOwner.kind === 'project' && secret.owner.projectId === nextOwner.projectId
      : nextOwner.kind === 'person' && secret.owner.personId === nextOwner.personId;
  if (sameOwner && nextOwnerKey !== undefined && nextOwnerKey.keyId !== ownerKey.keyId) {
    throw new SafeKeyringError();
  }
  const value = keyring.openValue(secret, ownerKey);
  try {
    const destinationKey =
      nextOwnerKey ?? (sameOwner ? ownerKey : keyring.createOwnerKey(nextOwner));
    const sealed = keyring.sealValue(
      value,
      { ...secret, owner: nextOwner, version: secret.version + 1 },
      destinationKey,
    );
    writeFrame(socket, { type: 'resealed', ownerKey: destinationKey, ...sealed }, true);
  } finally {
    value.fill(0);
  }
}

async function serveConnection(socket: Socket, context: ConnectionContext): Promise<void> {
  const { keyring } = context;
  const frames = frameReader(socket);
  const aborted = new AbortController();
  socket.once('close', () => aborted.abort());
  // Created per connection, so the budget starts when the Server connects.
  const resolution = AbortSignal.any([
    aborted.signal,
    AbortSignal.timeout(context.resolutionBudgetMs),
  ]);
  try {
    const incoming = await withTimeout(frames.next(), REQUEST_FRAME_TIMEOUT_MS);
    const guarded = protectionRequiredFrameSchema.safeParse(incoming);
    if (guarded.success && (keyring === undefined || context.approvalStatePath === undefined)) {
      throw new SafeApprovalRefusedError('unavailable');
    }
    const first = guarded.success ? guarded.data.delivery : incoming;
    if (statusRequestSchema.safeParse(first).success) {
      if (keyring === undefined && context.approvalStatePath !== undefined) {
        writeFrame(socket, { type: 'status', operations: [], available: false }, true);
        return;
      }
      const operations = [
        ...SECRET_SAFE_OPERATIONS,
        ...(keyring === undefined
          ? []
          : BUILTIN_SAFE_OPERATIONS.filter(
              (operation) => operation !== 'escrow' || context.escrowPinPath !== undefined,
            )),
        ...(context.placeholders?.() === undefined ? [] : [PLACEHOLDER_SAFE_OPERATION]),
        ...(context.approvalStatePath === undefined || keyring === undefined
          ? []
          : [
              DEVICE_APPROVAL_SAFE_OPERATION,
              SAFE_SECRET_PROTECTION_OPERATION,
              'protected-delivery',
              SAFE_EMERGENCY_STOP_OPERATION,
            ]),
      ];
      writeFrame(socket, { type: 'status', operations }, true);
      return;
    }
    // Not `serveRelease`: a placeholder's value stays in the Safe, so it is no plaintext
    // release for the release log (ADR 0035/0036). Which secrets a project may use, and
    // where, is the Server's decision here as for `release` and `use-http`.
    const approvalPath = context.approvalStatePath;
    const safe =
      keyring === undefined ? undefined : safeApprovalFingerprint(keyring.importKey.publicKey);
    const checkProtectionState =
      approvalPath === undefined
        ? undefined
        : async () => {
            if (safe === undefined) requiresEmergencyState(context);
            else await listApprovalDevices({ path: approvalPath, safe });
          };
    let placeholderSecret: BuiltinSecretSource['secret'] | undefined;
    const placeholderAnswer = await answerPlaceholderFrame(first, {
      secretIdentity: () => placeholderSecret,
      checkProtectionState,
      registry: context.placeholders?.(),
      projectOfPeer: (fingerprint) => context.placeholderPeerProject?.(fingerprint),
      resolve: async (source, projectId) => {
        const parsed = releaseFrameSchema.shape.source.safeParse(source);
        if (!parsed.success) return Promise.reject(new SecretPlaceholderRefusedError());
        if ('storage' in parsed.data) {
          placeholderSecret = parsed.data.secret;
          await assertLegacyUse(context, parsed.data.secret, projectId);
        } else {
          await assertEmergencyUse(context, projectId, []);
        }
        return resolveSource(context, parsed.data, projectId, resolution);
      },
    });
    if (placeholderAnswer !== undefined) {
      writeFrame(socket, placeholderAnswer, true);
      return;
    }
    const approvalAnswer = await answerApprovalDeviceFrame(first, {
      path: safe === undefined ? undefined : context.approvalStatePath,
      safe,
    });
    if (approvalAnswer !== undefined) {
      writeFrame(socket, approvalAnswer, true);
      return;
    }
    const protection =
      (await answerEmergencyFrame(first, context)) ??
      (await answerSecretProtection(first, context));
    if (protection !== undefined) {
      writeFrame(socket, protection, true);
      return;
    }
    const cliRelease = cliReleaseFrameSchema.safeParse(first);
    if (cliRelease.success) {
      const { projectId } = cliRelease.data;
      const answer = await releaseCliDeliveries(cliRelease.data, {
        registry: context.placeholders?.(),
        projectOfPeer: (fingerprint) => context.placeholderPeerProject?.(fingerprint),
        ...createCliApprovalFence(context, resolution, projectId),
        checkEmergencyUse: (secrets) => assertEmergencyUse(context, projectId, secrets),
        resolve: (source) => resolveSource(context, source, projectId, resolution),
        logReleases: (secrets) => logRelease(context, secrets, projectId),
        signal: resolution,
        releaseValueBytes: RELEASE_VALUE_BYTES,
        frameBytes: FRAME_BYTES,
        checkProtectionState,
      });
      writeFrame(socket, answer, true);
      return;
    }
    const release = releaseFrameSchema.safeParse(first);
    if (release.success) {
      await serveRelease(socket, release.data, context, resolution);
      return;
    }
    if (keyring !== undefined && publicKeyRequestSchema.safeParse(first).success) {
      writeFrame(socket, { type: 'public-key', key: keyring.importKey }, true);
      return;
    }
    const hybridKey = hybridKeyRequestSchema.safeParse(first);
    if (keyring !== undefined && hybridKey.success) {
      const proof = keyring.proveHybridImportKey(hybridKey.data.challenge);
      writeFrame(socket, { type: 'hybrid-key', key: keyring.hybridImportKey, proof }, true);
      return;
    }
    const imported = importFrameSchema.safeParse(first);
    if (imported.success) {
      if (keyring === undefined) throw new RestrictedHttpJsonRejectedError();
      await serveImport(socket, imported.data, keyring, context);
      return;
    }
    const reseal = resealFrameSchema.safeParse(first);
    if (reseal.success) {
      if (keyring === undefined) throw new RestrictedHttpJsonRejectedError();
      await assertResealAllowed(context, reseal.data.secret);
      serveReseal(socket, reseal.data, keyring);
      return;
    }
    const escrow = escrowFrameSchema.safeParse(first);
    if (escrow.success) {
      if (keyring === undefined || context.escrowPinPath === undefined)
        throw new RestrictedHttpJsonRejectedError();
      const result = await escrowSafeMasterKey({
        pinPath: context.escrowPinPath,
        keyring,
        recipient: escrow.data.recipient,
        keyGeneration: escrow.data.keyGeneration,
      });
      writeFrame(
        socket,
        {
          type: 'escrowed',
          reason: result.reason,
          masterKeyId: result.masterKeyId,
          keyGeneration: result.keyGeneration,
          recipientFingerprint: result.recipientFingerprint,
          envelope: Buffer.from(result.envelope).toString('base64'),
        },
        true,
      );
      return;
    }
    const parsed = useHttpFrameSchema.safeParse(first);
    if (!parsed.success) throw new RestrictedHttpJsonRejectedError();
    const frame = parsed.data;
    await authorizeHttp(context, frame, true);
    const sources = new Map(frame.secrets.map((source) => [source.reference, source]));
    let approvalFailure: SafeApprovalRefusedError | SafeApprovalStateDamagedError | undefined;
    const connector = createRestrictedHttpJsonConnector({
      profile: {
        id: 'project-http',
        projectId: frame.projectId,
        secretPolicy: { mode: 'per-request-approval' },
        ...PROFILE,
      },
      resolveSecret: async (reference) => {
        const source = sources.get(reference);
        if (source === undefined) throw new RestrictedHttpJsonRejectedError();
        return resolveSource(context, source, frame.projectId, resolution);
      },
      authorizeConnection: async (requestHash) => {
        writeFrame(socket, { type: 'ready', requestHash });
        const decision = decisionFrameSchema.safeParse(
          await withTimeout(frames.next(), DECISION_TIMEOUT_MS),
        );
        return decision.success && decision.data.type === 'proceed';
      },
      consumeApproval: async (_requestHash, transportSignal) => {
        try {
          await authorizeHttp(context, frame, false, transportSignal ?? aborted.signal);
          return true;
        } catch (error) {
          if (
            error instanceof SafeApprovalRefusedError ||
            error instanceof SafeApprovalStateDamagedError
          )
            approvalFailure = error;
          throw error;
        }
      },
      transport: (request) =>
        context.transport({
          ...request,
          signal:
            request.signal === undefined
              ? aborted.signal
              : AbortSignal.any([request.signal, aborted.signal]),
        }),
    });
    const result = await connector.execute(frame.request).catch((error: unknown) => {
      throw approvalFailure ?? error;
    });
    writeFrame(socket, { type: 'result', ...result }, true);
  } catch (error) {
    writeFrame(socket, errorFrame(error), true);
  }
}

/** Sends one frame and reads the single answer; any transport failure throws `failure()`. */
async function exchange(
  socketPath: string,
  frame: unknown,
  options: { timeoutMs: number; signal?: AbortSignal | undefined; failure: () => Error },
): Promise<unknown> {
  const socket = await connect(socketPath);
  const abort = (): void => {
    socket.destroy();
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    if (options.signal?.aborted === true) throw options.failure();
    const frames = frameReader(socket);
    writeFrame(socket, frame);
    return await withTimeout(frames.next(), options.timeoutMs);
  } catch {
    throw options.failure();
  } finally {
    options.signal?.removeEventListener('abort', abort);
    socket.destroy();
  }
}

/**
 * Asks the Safe whether it offers `operation`. Throws {@link SecretSafeUnavailableError}
 * when it cannot be reached and {@link SecretSafeOutdatedError} when it answers without
 * offering it. Call this before decrypting anything the operation would need.
 */
export async function assertSecretSafeOperation(
  socketPath: string,
  operation: SecretSafeOperation,
  options: { timeoutMs?: number } = {},
): Promise<void> {
  const answer = await exchange(
    socketPath,
    { type: 'status' },
    {
      timeoutMs: options.timeoutMs ?? REQUEST_FRAME_TIMEOUT_MS,
      failure: () => new SecretSafeUnavailableError(),
    },
  );
  const status = statusFrameSchema.safeParse(answer);
  if (status.success && status.data.available === false) throw new SecretSafeUnavailableError();
  // A Safe that predates `status` answers it with a rejection.
  if (!status.success || !status.data.operations.includes(operation)) {
    throw new SecretSafeOutdatedError(operation);
  }
}

/**
 * Fetches one value through the Safe for delivery into a sandbox (trusted CLI, managed dev
 * server). Doppler failures surface as {@link DopplerSecretResolutionError} with the phase
 * the Safe reported; the caller owns and wipes the returned buffer.
 */
export async function releaseSecretValue(options: {
  /** Require enforcement on the receiving connection even if the gateway has restarted. */
  requireProtection?: boolean;
  socketPath: string;
  projectId: string;
  source: SecretReleaseSource;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<Uint8Array> {
  const generic = (): DopplerSecretResolutionError =>
    new DopplerSecretResolutionError('Secret resolution failed. No secret value was exposed.');
  // A Safe that drops the connection or never answers is reported like an unreachable one,
  // so the operator learns to look at the gateway rather than at Doppler.
  const answer = await exchange(
    options.socketPath,
    deliveryFrame(
      { type: 'release', version: 1, projectId: options.projectId, source: options.source },
      options.requireProtection,
    ),
    {
      timeoutMs: options.timeoutMs ?? CLIENT_TIMEOUT_MS,
      signal: options.signal,
      failure: () => new SecretSafeUnavailableError(),
    },
  );
  const value = valueFrameSchema.safeParse(answer);
  if (value.success) return Buffer.from(value.data.value, 'base64');
  rethrowApprovalRefusal(answer);
  throwDopplerFailure(answer);
  throw generic();
}

/** Rethrows a Doppler failure the Safe reported with its phase; returns for any other answer. */
function throwDopplerFailure(answer: unknown): void {
  const failure = errorFrameSchema.safeParse(answer);
  if (failure.success && failure.data.kind === 'doppler' && failure.data.phase !== undefined) {
    const { phase, httpStatus, projectConfiguration } = failure.data;
    const status = httpStatus === undefined ? '' : ` (HTTP ${String(httpStatus)})`;
    const configuration =
      projectConfiguration === undefined
        ? ''
        : `, project configuration \`${projectConfiguration}\``;
    throw new DopplerSecretResolutionError(
      `Secret resolution failed during ${phase}${status}${configuration}. No secret value was exposed.`,
      phase,
      httpStatus,
      projectConfiguration,
    );
  }
}

/**
 * The Server side of one brokered HTTP call. `authorize` runs when the Safe is ready to
 * connect; it commits the approval and returns whether the request may proceed. Failures
 * surface as the errors the in-process connector raised: a rejection, a JWT key mismatch,
 * or {@link SecretSafeUnavailableError} when the Safe cannot be reached at all.
 */
export async function useSecretHttp(options: {
  /** Require enforcement on the receiving connection even if the gateway has restarted. */
  requireProtection?: boolean;
  socketPath: string;
  projectId: string;
  request: unknown;
  secrets: readonly SecretHttpSource[];
  approval?: DeviceSignedApproval | undefined;
  authorize: (requestHash: string) => Promise<boolean>;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<RestrictedHttpJsonResult> {
  const expectedHash = restrictedHttpRequestHash(options.request);
  const socket = await connect(options.socketPath);
  const frames = frameReader(socket);
  const abort = (): void => {
    socket.destroy();
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    if (options.signal?.aborted === true) throw new RestrictedHttpJsonRejectedError();
    return await withTimeout(
      (async () => {
        writeFrame(
          socket,
          deliveryFrame(
            {
              type: 'use-http',
              version: 1,
              projectId: options.projectId,
              request: options.request,
              secrets: options.secrets,
              approval: options.approval,
            },
            options.requireProtection,
          ),
        );
        let frame = await frames.next();
        const ready = readyFrameSchema.safeParse(frame);
        // A result is accepted only after this side sent `proceed`: the approval is the
        // Server's to commit, and a Safe that skipped asking for it gets nothing through.
        let proceeded = false;
        if (ready.success) {
          try {
            proceeded =
              ready.data.requestHash === expectedHash &&
              options.signal?.aborted !== true &&
              !socket.destroyed &&
              (await options.authorize(expectedHash));
          } finally {
            writeFrame(socket, { type: proceeded ? 'proceed' : 'refuse' });
          }
          if (!proceeded) throw new RestrictedHttpJsonRejectedError();
          frame = await frames.next();
        }
        const result = resultFrameSchema.safeParse(frame);
        if (result.success && proceeded) {
          const { status, body, truncated, note } = result.data;
          return {
            status,
            body,
            ...(truncated === undefined ? {} : { truncated }),
            ...(note === undefined ? {} : { note }),
          };
        }
        rethrowApprovalRefusal(frame);
        const failure = errorFrameSchema.safeParse(frame);
        if (failure.success && failure.data.kind === 'jwt' && failure.data.message !== undefined) {
          throw new BrokeredJwtError(failure.data.message);
        }
        throw new RestrictedHttpJsonRejectedError();
      })(),
      options.timeoutMs ?? CLIENT_TIMEOUT_MS,
    );
  } catch (error) {
    if (error instanceof BrokeredJwtError || error instanceof SafeApprovalRefusedError) throw error;
    throw new RestrictedHttpJsonRejectedError();
  } finally {
    options.signal?.removeEventListener('abort', abort);
    socket.destroy();
  }
}

/** The Safe's import key, which the app encrypts new values for (ADR 0035). */
export async function readSafeImportKey(options: {
  socketPath: string;
  timeoutMs?: number;
}): Promise<SafeImportKey> {
  const answer = await exchange(
    options.socketPath,
    { type: 'public-key' },
    {
      timeoutMs: options.timeoutMs ?? REQUEST_FRAME_TIMEOUT_MS,
      failure: () => new SecretSafeUnavailableError(),
    },
  );
  const frame = publicKeyFrameSchema.safeParse(answer);
  if (!frame.success) throw new SecretSafeOutdatedError('public-key');
  return frame.data.key;
}

/**
 * The Safe's hybrid import key (ADR 0037) with its proof for the app's `challenge`, a
 * fresh X25519 public key. The Server forwards both; only the app checks the proof.
 */
export async function readSafeHybridImportKey(options: {
  socketPath: string;
  challenge: string;
  timeoutMs?: number;
}): Promise<SafeHybridImportKeyAnswer> {
  const answer = await exchange(
    options.socketPath,
    { type: 'hybrid-key', challenge: options.challenge },
    {
      timeoutMs: options.timeoutMs ?? REQUEST_FRAME_TIMEOUT_MS,
      failure: () => new SecretSafeUnavailableError(),
    },
  );
  const frame = hybridKeyFrameSchema.safeParse(answer);
  if (frame.success) return { key: frame.data.key, proof: frame.data.proof };
  // The Safe refuses a malformed or low-order challenge with `rejected`; any other answer
  // is the Safe's own failure, not the device's.
  const failure = errorFrameSchema.safeParse(answer);
  if (failure.success && failure.data.kind === 'rejected') throw new SafeKeyringError();
  throw new SecretSafeUnavailableError();
}

/**
 * Hands a value the app encrypted to the Safe and returns it sealed under its owner's
 * data key, with that key wrapped: `ownerKey` is the one passed in, or a new one the
 * caller stores. Throws {@link SafeKeyringError} when the Safe refuses the import, for
 * example because the binding differs from the one the app encrypted for.
 */
export async function importSafeSecret(options: {
  socketPath: string;
  binding: SafeImportBinding;
  envelope: SafeImportEnvelope;
  approval?: DeviceSignedApproval | undefined;
  ownerKey?: WrappedOwnerKey | undefined;
  timeoutMs?: number;
}): Promise<{ ownerKey: WrappedOwnerKey; sealed: SealedValue }> {
  const answer = await exchange(
    options.socketPath,
    {
      type: 'import',
      version: 1,
      binding: options.binding,
      envelope: options.envelope,
      approval: options.approval,
      ...(options.ownerKey === undefined ? {} : { ownerKey: options.ownerKey }),
    },
    {
      timeoutMs: options.timeoutMs ?? REQUEST_FRAME_TIMEOUT_MS,
      failure: () => new SecretSafeUnavailableError(),
    },
  );
  // A Safe without its master key cannot tell the import apart from any other frame it
  // does not offer; the Server checks `status` first and reports that case itself.
  rethrowApprovalRefusal(answer);
  const frame = importedFrameSchema.safeParse(answer);
  // A Safe that kept a given owner key must hand back that very key.
  if (
    !frame.success ||
    (options.ownerKey !== undefined && frame.data.ownerKey.keyId !== options.ownerKey.keyId) ||
    frame.data.keyId !== frame.data.ownerKey.keyId
  ) {
    throw new SafeKeyringError();
  }
  const { keyId, nonce, ciphertext } = frame.data;
  // Keep the caller's stored key rather than a copy the Safe sent back.
  return {
    ownerKey: options.ownerKey ?? frame.data.ownerKey,
    sealed: { keyId, nonce, ciphertext },
  };
}

/** Returns the stored value sealed under the next owner and version. */
export async function resealSafeSecret(options: {
  socketPath: string;
  secret: BuiltinSecretSource['secret'];
  ownerKey: WrappedOwnerKey;
  nextOwner: SafeKeyOwner;
  nextOwnerKey?: WrappedOwnerKey | undefined;
  timeoutMs?: number;
}): Promise<{ ownerKey: WrappedOwnerKey; sealed: SealedValue }> {
  const answer = await exchange(
    options.socketPath,
    {
      type: 'reseal',
      version: 1,
      secret: options.secret,
      ownerKey: options.ownerKey,
      nextOwner: options.nextOwner,
      ...(options.nextOwnerKey === undefined ? {} : { nextOwnerKey: options.nextOwnerKey }),
    },
    {
      timeoutMs: options.timeoutMs ?? REQUEST_FRAME_TIMEOUT_MS,
      failure: () => new SecretSafeUnavailableError(),
    },
  );
  rethrowApprovalRefusal(answer);
  const frame = resealedFrameSchema.safeParse(answer);
  if (
    !frame.success ||
    (options.nextOwnerKey !== undefined &&
      frame.data.ownerKey.keyId !== options.nextOwnerKey.keyId) ||
    frame.data.keyId !== frame.data.ownerKey.keyId
  ) {
    throw new SafeKeyringError();
  }
  const { keyId, nonce, ciphertext } = frame.data;
  return {
    ownerKey: options.nextOwnerKey ?? frame.data.ownerKey,
    sealed: { keyId, nonce, ciphertext },
  };
}

/** What the Server stores of an escrow: the envelope and the facts it can show. */
export type SafeKeyEscrowResult = Omit<SafeKeyEscrow, 'envelope'> & { envelope: string };

/**
 * Asks the Safe to escrow its master key for the backup recipient. Throws
 * {@link SafeKeyEscrowRefusedError} when the Safe refuses the recipient, because it
 * pinned another one and the key generation is not higher.
 */
export async function escrowSafeKey(options: {
  socketPath: string;
  recipient: string;
  keyGeneration: number;
  timeoutMs?: number;
}): Promise<SafeKeyEscrowResult> {
  const answer = await exchange(
    options.socketPath,
    {
      type: 'escrow',
      version: 1,
      recipient: options.recipient,
      keyGeneration: options.keyGeneration,
    },
    {
      timeoutMs: options.timeoutMs ?? REQUEST_FRAME_TIMEOUT_MS,
      failure: () => new SecretSafeUnavailableError(),
    },
  );
  const frame = escrowedFrameSchema.safeParse(answer);
  if (
    frame.success &&
    frame.data.keyGeneration === options.keyGeneration &&
    frame.data.recipientFingerprint === recipientFingerprint(options.recipient)
  ) {
    const { reason, masterKeyId, keyGeneration, recipientFingerprint, envelope } = frame.data;
    return { reason, masterKeyId, keyGeneration, recipientFingerprint, envelope };
  }
  const failure = errorFrameSchema.safeParse(answer);
  if (failure.success && failure.data.kind === 'escrow-refused') {
    throw new SafeKeyEscrowRefusedError(
      'The Safe refused to escrow its key for this recovery key.',
    );
  }
  throw new SafeKeyringError();
}

/**
 * Binds a fresh placeholder to one secret (ADR 0036). The Safe resolves the value from
 * `source` itself and keeps it; only the placeholder comes back. Doppler failures surface
 * as for {@link releaseSecretValue}; any other refusal as
 * {@link SecretPlaceholderRefusedError}.
 */
export async function issueSecretPlaceholder(options: {
  /** Require enforcement on the receiving connection even if the gateway has restarted. */
  requireProtection?: boolean;
  socketPath: string;
  request: SecretPlaceholderIssue;
  source: SecretReleaseSource;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<SecretPlaceholderIssued> {
  const answer = await exchange(
    options.socketPath,
    deliveryFrame(
      { type: 'placeholder-issue', version: 1, request: options.request, source: options.source },
      options.requireProtection,
    ),
    {
      timeoutMs: options.timeoutMs ?? CLIENT_TIMEOUT_MS,
      signal: options.signal,
      failure: () => new SecretSafeUnavailableError(),
    },
  );
  const issued = placeholderFrameSchema.safeParse(answer);
  if (issued.success)
    return { placeholder: issued.data.placeholder, expiresAt: issued.data.expiresAt };
  rethrowApprovalRefusal(answer);
  throwDopplerFailure(answer);
  throw new SecretPlaceholderRefusedError();
}

/**
 * Extends and narrows a live placeholder; refused for an expired, revoked or unknown one.
 * An abort before the frame is sent keeps the renewal from reaching the Safe; one after it
 * may still have been applied, as with {@link issueSecretPlaceholder}.
 */
export async function renewSecretPlaceholder(options: {
  socketPath: string;
  request: SecretPlaceholderRenew;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<SecretPlaceholderIssued> {
  const answer = await exchange(
    options.socketPath,
    { type: 'placeholder-renew', version: 1, request: options.request },
    {
      timeoutMs: options.timeoutMs ?? REQUEST_FRAME_TIMEOUT_MS,
      signal: options.signal,
      failure: () => new SecretSafeUnavailableError(),
    },
  );
  const renewed = placeholderFrameSchema.safeParse(answer);
  if (!renewed.success) throw new SecretPlaceholderRefusedError();
  return { placeholder: renewed.data.placeholder, expiresAt: renewed.data.expiresAt };
}

/**
 * Ends a placeholder at once. Revoking an unknown one succeeds, so a retry is safe. It
 * takes no abort signal: a revoke cancelled with a client's request would leave the
 * placeholder usable until it expires, so it always runs to its timeout.
 */
export async function revokeSecretPlaceholder(options: {
  socketPath: string;
  request: SecretPlaceholderRevoke;
  timeoutMs?: number;
}): Promise<void> {
  const answer = await exchange(
    options.socketPath,
    { type: 'placeholder-revoke', version: 1, request: options.request },
    {
      timeoutMs: options.timeoutMs ?? REQUEST_FRAME_TIMEOUT_MS,
      failure: () => new SecretSafeUnavailableError(),
    },
  );
  if (!placeholderRevokedFrameSchema.safeParse(answer).success) {
    throw new SecretPlaceholderRefusedError();
  }
}

/** Throws the Safe's refusal of a device approval, or a plain one for anything else. */
export function throwApprovalFailure(answer: unknown): never {
  rethrowApprovalRefusal(answer);
  throw new RestrictedHttpJsonRejectedError();
}

function rethrowApprovalRefusal(answer: unknown): void {
  const failure = errorFrameSchema.safeParse(answer);
  if (failure.success && failure.data.kind === 'approval-refused') {
    throw new SafeApprovalRefusedError(failure.data.reason ?? 'unavailable');
  }
}

export async function approvalExchange(socketPath: string, frame: unknown, timeoutMs?: number) {
  return exchange(socketPath, frame, {
    timeoutMs: timeoutMs ?? REQUEST_FRAME_TIMEOUT_MS,
    failure: () => new SecretSafeUnavailableError(),
  });
}

/** Reads or changes the Safe's protection state for one secret (ADR 0038). */
export async function accessSafeSecretProtection(options: {
  socketPath: string;
  projectId: string;
  secretId: string;
  approval?: DeviceSignedApproval | undefined;
  current?: Omit<BuiltinSecretSource, 'reference'>;
  timeoutMs?: number;
}): Promise<z.infer<typeof protectionAnswerSchema>> {
  const { socketPath, timeoutMs, ...request } = options;
  const answer = await approvalExchange(
    socketPath,
    { type: 'secret-protection', ...request },
    timeoutMs,
  );
  const parsed = protectionAnswerSchema.safeParse(answer);
  if (parsed.success) return parsed.data;
  return throwApprovalFailure(answer);
}

export async function releaseSafeCliSecrets(options: {
  socketPath: string;
  projectId: string;
  request: z.input<typeof trustedCliRequestSchema>;
  deliveries: readonly SafeCliDelivery[];
  approval?: DeviceSignedApproval;
  timeoutMs?: number;
}): Promise<z.infer<typeof cliReleaseAnswerSchema>['deliveries']> {
  const { socketPath, timeoutMs, ...request } = options;
  const frame = { type: 'cli-release', ...request };
  const answer = await approvalExchange(socketPath, frame, timeoutMs ?? CLIENT_TIMEOUT_MS);
  const parsed = cliReleaseAnswerSchema.safeParse(answer);
  if (
    parsed.success &&
    parsed.data.deliveries.length === request.deliveries.length &&
    parsed.data.deliveries.every(
      (entry, index) => entry.delivery === request.deliveries[index]?.delivery,
    )
  ) {
    return parsed.data.deliveries;
  }
  return throwApprovalFailure(answer);
}

export {
  listSafeApprovalDevices,
  enrollSafeApprovalDevice,
  removeSafeApprovalDevice,
} from './secret-safe-device-client.js';

function connect(socketPath: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    socket.once('connect', () => {
      socket.off('error', onError);
      resolve(socket);
    });
    const onError = (error: NodeJS.ErrnoException): void => {
      socket.destroy();
      reject(
        ['ENOENT', 'ECONNREFUSED', 'ENOTSOCK', 'EACCES', 'EPERM'].includes(error.code ?? '')
          ? new SecretSafeUnavailableError()
          : new RestrictedHttpJsonRejectedError(),
      );
    };
    socket.once('error', onError);
  });
}

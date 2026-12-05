import { createHash } from 'node:crypto';
import {
  brokeredHttpRequestAliases,
  type SafeImportBinding,
  type SafeImportEnvelope,
  type SafeImportKey,
} from '@verity/secret-contracts';
import {
  assertSecretSafeOperation,
  importSafeSecret,
  readSafeImportKey,
  releaseSecretValue,
  restrictedHttpRequestHash,
  SecretSafeOutdatedError,
  SecretSafeUnavailableError,
  useSecretHttp,
  type SealedValue,
  type SecretHttpSource,
  type SecretSafeOperation,
  type WrappedOwnerKey,
} from '@verity/vault';
import type { BrokeredHttpProjectBinding } from './brokered-http-tool.js';
import type { createStoreDopplerCredentials, DopplerPerson } from './doppler-credential.js';
import { resolveSecretReference } from './doppler-secret-reference.js';
import { listDopplerProjectSecretNames } from './doppler-secret-resolver.js';
import {
  assertProjectTransportAuthority,
  projectTransportSignal,
} from './project-transport-authority.js';
import {
  createRestrictedHttpJsonConnector,
  RestrictedHttpJsonRejectedError,
  type RestrictedHttpJsonRequest,
  type RestrictedHttpJsonTransport,
} from './restricted-http-json-connector.js';
import type { SecretAuditLog } from './secret-audit-log.js';

export const listSecretNames = listDopplerProjectSecretNames;

/**
 * Appends a `secret_used` audit event. Callers record once the use is authorized and the
 * value is about to be released, so the event means "released for this use", not that the
 * upstream call succeeded. A call that references no secret records nothing.
 */
export type RecordSecretUse = (input: {
  projectId: string;
  person: DopplerPerson;
  references: readonly string[];
  delivery: 'http' | 'cli' | 'dev-server';
  targetHost?: string;
}) => Promise<void>;

/** Resolves one secret name inside one binding with the calling person's token. */
export type BrokeredSecretResolver = (input: {
  projectId: string;
  connectionId: string;
  dopplerProject: string;
  dopplerConfig: string;
  secretName: string;
  /** The calling turn; its person's Doppler connection resolves the secret. */
  person: DopplerPerson;
}) => Promise<Uint8Array>;

/** Resolves a reference (`NAME` or `project/config/NAME`) against the bindings. */
function releaseReferencedSecret(
  resolveSecret: BrokeredSecretResolver,
  bindings: readonly BrokeredHttpProjectBinding[],
  input: { projectId: string; reference: string; person: DopplerPerson },
): Promise<Uint8Array> {
  const { binding, name } = resolveSecretReference(bindings, input.reference);
  return resolveSecret({
    projectId: input.projectId,
    connectionId: binding.connectionId,
    dopplerProject: binding.dopplerProject,
    dopplerConfig: binding.dopplerConfig,
    secretName: name,
    person: input.person,
  });
}

/** One brokered HTTP call as the tool hands it to the secret access layer. */
export interface UseHttpInput {
  request: RestrictedHttpJsonRequest;
  projectId: string;
  sessionId: string;
  turnId: string;
  bindings: readonly BrokeredHttpProjectBinding[];
  /** Local delivery only (tests and the canary); the Safe service owns its transport. */
  transport?: RestrictedHttpJsonTransport;
  consumeApproval: (requestHash: string) => Promise<boolean>;
}

function useHttpSecret({
  request,
  projectId,
  sessionId,
  turnId,
  bindings,
  resolveSecret,
  transport,
  consumeApproval,
}: UseHttpInput & { resolveSecret: BrokeredSecretResolver }) {
  if (transport === undefined) throw new Error('local brokered HTTP requires a transport');
  const connector = createRestrictedHttpJsonConnector({
    profile: {
      id: 'project-http',
      projectId,
      secretPolicy: { mode: 'per-request-approval' },
      timeoutMs: 15_000,
      maxRequestBytes: 65_536,
      maxResponseBytes: 65_536,
    },
    resolveSecret: (reference) =>
      releaseReferencedSecret(resolveSecret, bindings, {
        projectId,
        reference,
        person: { sessionId, turnId },
      }),
    consumeApproval,
    transport,
  });
  return connector.execute(request);
}

/**
 * Brokered HTTP through the Safe service (ADR 0034). The Server decrypts the person's
 * Doppler token for each referenced binding and hands it over with the request; the Safe
 * fetches the values, builds the credential, checks the destination and redacts the
 * answer. The approval is committed here, when the Safe reports it is ready to connect,
 * and the session's transport authority is rechecked at the same moment, exactly as the
 * in-process transport did. Nothing falls back to resolving values in the Server.
 */
async function useHttpViaSafe(
  input: UseHttpInput,
  deps: {
    socketPath: string | undefined;
    dopplerCredentialFor: ReturnType<typeof createStoreDopplerCredentials>;
    dopplerPersonId: (person: DopplerPerson) => Promise<string | null>;
  },
) {
  if (input.transport !== undefined) {
    throw new Error('brokered HTTP through the Safe service does not accept a local transport');
  }
  // Validates the request first, so an invalid call never decrypts a token.
  const expectedHash = restrictedHttpRequestHash(input.request);
  const socketPath = await requireSafe(deps.socketPath, 'use-http');
  const tokens: Uint8Array[] = [];
  let secrets: SecretHttpSource[];
  try {
    const userId = await deps.dopplerPersonId({
      sessionId: input.sessionId,
      turnId: input.turnId,
    });
    secrets = [];
    for (const reference of new Set(brokeredHttpRequestAliases(input.request))) {
      const { binding, name } = resolveSecretReference(input.bindings, reference);
      const scope = {
        projectId: input.projectId,
        dopplerProject: binding.dopplerProject,
        dopplerConfig: binding.dopplerConfig,
        secretName: name,
      };
      const token = await deps.dopplerCredentialFor(
        userId,
        input.projectId,
        binding.connectionId,
        scope,
      );
      tokens.push(token);
      secrets.push({
        reference,
        dopplerProject: scope.dopplerProject,
        dopplerConfig: scope.dopplerConfig,
        secretName: name,
        // The frame is JSON, so the token crosses as a string. Strings cannot be wiped;
        // that copy lives until this call returns and is accepted (ADR 0034: the Server
        // still decrypts each Doppler credential a request needs).
        token: Buffer.from(token.buffer, token.byteOffset, token.byteLength).toString('utf8'),
      });
    }
  } catch {
    // The in-process connector reported every credential failure as a rejection.
    throw new RestrictedHttpJsonRejectedError();
  } finally {
    for (const token of tokens) token.fill(0);
  }
  try {
    return await useSecretHttp({
      socketPath,
      projectId: input.projectId,
      request: input.request,
      secrets,
      authorize: async (requestHash) => {
        // Commit only the fence of the request this Server sent.
        if (requestHash !== expectedHash) return false;
        if (!(await input.consumeApproval(requestHash))) return false;
        await assertProjectTransportAuthority();
        return true;
      },
      signal: projectTransportSignal(AbortSignal.timeout(SAFE_HTTP_TIMEOUT_MS)),
    });
  } catch (error) {
    reportSafeFailure(error, socketPath, 'use-http');
    throw error;
  }
}

/**
 * Checks that the Safe offers `operation` before anything is decrypted for it. There is
 * no fallback: an unreachable or outdated Safe fails the call with a Secret Safe
 * connection error, and the operator log says what to do.
 */
async function requireSafe(
  socketPath: string | undefined,
  operation: SecretSafeOperation,
): Promise<string> {
  if (socketPath === undefined) {
    console.error(
      'verity: no agent gateway is configured, so the Secret Safe service cannot ' +
        `${SAFE_OPERATION_PURPOSE[operation]}`,
    );
    throw new SecretSafeUnavailableError();
  }
  try {
    await assertSecretSafeOperation(socketPath, operation);
  } catch (error) {
    reportSafeFailure(error, socketPath, operation);
    throw error;
  }
  return socketPath;
}

const SAFE_OPERATION_PURPOSE: Record<SecretSafeOperation, string> = {
  'use-http': 'perform brokered HTTP requests',
  release: 'release secrets for the trusted CLI and managed dev servers',
  builtin: 'use secrets stored in Verity',
  'public-key': 'accept new secrets stored in Verity',
  import: 'accept new secrets stored in Verity',
};

/** Built-in storage also needs the Safe's master key, which a current gateway may lack. */
const BUILTIN_OPERATIONS: ReadonlySet<SecretSafeOperation> = new Set([
  'builtin',
  'public-key',
  'import',
]);

function reportSafeFailure(error: unknown, socketPath: string, operation: SecretSafeOperation) {
  if (error instanceof SecretSafeOutdatedError) {
    console.error(
      `verity: the Secret Safe service at ${socketPath} does not offer \`${operation}\`; ` +
        (BUILTIN_OPERATIONS.has(operation)
          ? 'check that the agent gateway is from the same release as the Server and that ' +
            'its log does not report an unusable Safe master key'
          : 'update the agent gateway container to the same release as the Server'),
    );
  } else if (error instanceof SecretSafeUnavailableError) {
    console.error(
      `verity: the Secret Safe service is unreachable at ${socketPath}; it needs an agent ` +
        `gateway container from the same release as the Server to ${SAFE_OPERATION_PURPOSE[operation]}`,
    );
  }
}

/** What the Server asks of the Safe to store a built-in secret (ADR 0035). */
export interface SafeStorageClient {
  /** The Safe's public import key, which the app encrypts new values for. */
  importKey(): Promise<SafeImportKey>;
  /** Seals a value the app encrypted; `ownerKey` is the owner's stored data key, if any. */
  importValue(input: {
    binding: SafeImportBinding;
    envelope: SafeImportEnvelope;
    ownerKey?: WrappedOwnerKey | undefined;
  }): Promise<{ ownerKey: WrappedOwnerKey; sealed: SealedValue }>;
}

/**
 * The Safe's storage operations, each checked against the Safe's `status` first, so a
 * gateway without its master key fails as outdated, with the operator hint, rather than
 * as a refused import.
 */
export function createSafeStorageClient(socketPath: string | undefined): SafeStorageClient {
  return {
    importKey: async () => {
      const path = await requireSafe(socketPath, 'public-key');
      try {
        return await readSafeImportKey({ socketPath: path });
      } catch (error) {
        reportSafeFailure(error, path, 'public-key');
        throw error;
      }
    },
    importValue: async (input) => {
      const path = await requireSafe(socketPath, 'import');
      try {
        return await importSafeSecret({ socketPath: path, ...input });
      } catch (error) {
        reportSafeFailure(error, path, 'import');
        throw error;
      }
    },
  };
}

/** Upper bound of one delegated call: Doppler retries, DNS, approval and the upstream. */
const SAFE_HTTP_TIMEOUT_MS = 120_000;

export function createSecretAccess(
  dopplerCredentialFor: ReturnType<typeof createStoreDopplerCredentials>,
  dopplerPersonId: (person: DopplerPerson) => Promise<string | null>,
  audit: SecretAuditLog,
  /** The Safe service's socket; undefined when no gateway is configured. */
  secretHttpSocketPath?: string,
) {
  // Values for the trusted CLI and managed dev servers still pass through the Server,
  // because they are delivered into the sandbox, but the Safe fetches them (ADR 0034).
  const resolveSecret: BrokeredSecretResolver = async ({ person, connectionId, ...input }) => {
    const socketPath = await requireSafe(secretHttpSocketPath, 'release');
    const token = await dopplerCredentialFor(
      await dopplerPersonId(person),
      input.projectId,
      connectionId,
      input,
    );
    let tokenText: string;
    try {
      // As for brokered HTTP, the token crosses the socket as a string (see above).
      tokenText = Buffer.from(token.buffer, token.byteOffset, token.byteLength).toString('utf8');
    } finally {
      token.fill(0);
    }
    try {
      return await releaseSecretValue({
        socketPath,
        projectId: input.projectId,
        source: {
          dopplerProject: input.dopplerProject,
          dopplerConfig: input.dopplerConfig,
          secretName: input.secretName,
          token: tokenText,
        },
      });
    } catch (error) {
      reportSafeFailure(error, socketPath, 'release');
      throw error;
    }
  };
  const recordUse: RecordSecretUse = async ({
    projectId,
    person,
    references,
    delivery,
    targetHost,
  }) => {
    if (references.length === 0) return;
    const userId = await dopplerPersonId(person);
    await audit.append({
      projectId,
      kind: 'secret_used',
      aliases: [],
      providerBindings: [],
      usage: {
        references: [...new Set(references)],
        delivery,
        ...(targetHost === undefined ? {} : { targetHost }),
      },
      ...(userId === null ? {} : { actorHash: createHash('sha256').update(userId).digest('hex') }),
      recordedAt: new Date().toISOString(),
    });
  };
  return {
    ...createLocalSecretAccess(resolveSecret, recordUse),
    useHttp: (input: UseHttpInput) =>
      useHttpViaSafe(input, {
        socketPath: secretHttpSocketPath,
        dopplerCredentialFor,
        dopplerPersonId,
      }),
  };
}

export function createLocalSecretAccess(
  resolveSecret: BrokeredSecretResolver,
  recordUse?: RecordSecretUse,
) {
  return {
    useHttp: (input: UseHttpInput) => useHttpSecret({ ...input, resolveSecret }),
    release: (
      bindings: Parameters<typeof releaseReferencedSecret>[1],
      input: Parameters<typeof releaseReferencedSecret>[2],
    ) => releaseReferencedSecret(resolveSecret, bindings, input),
    recordUse,
  };
}

export type SecretAccess = ReturnType<typeof createLocalSecretAccess>;

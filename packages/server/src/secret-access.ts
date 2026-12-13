import { createHash } from 'node:crypto';
import {
  SAFE_DEVICE_APPROVAL_OPERATION,
  brokeredHttpRequestAliases,
  type SafeImportBinding,
  type SafeImportEnvelope,
  type SafeHybridImportKeyAnswer,
  type SafeImportKey,
  type SafeKeyOwner,
  type SecretPlaceholderIssue,
  type SecretPlaceholderIssued,
  type SecretPlaceholderRenew,
  type SecretPlaceholderRevoke,
  type DeviceSignedApproval,
  type ManagedDevServerApprovalRequest,
  type TrustedCliRequest,
} from '@verity/secret-contracts';
import {
  accessSafeSecretProtection,
  assertSafeDecoyCapability,
  createSafeDecoy,
  assertSecretSafeOperation,
  importSafeSecret,
  issueSecretPlaceholder,
  readSafeHybridImportKey,
  readSafeImportKey,
  releaseSafeCliSecrets,
  releaseSafeDevServerSecrets,
  releaseSecretValue,
  renewSecretPlaceholder,
  resealSafeSecret,
  revokeSecretPlaceholder,
  restrictedHttpRequestHash,
  SecretSafeOutdatedError,
  SecretSafeUnavailableError,
  useSecretHttp,
  type BuiltinSecretSource,
  type SealedValue,
  type SecretHttpSource,
  type SecretReleaseSource,
  type SecretSafeOperation,
  type WrappedOwnerKey,
} from '@verity/vault';
import type { BrokeredHttpProjectBinding } from './brokered-http-tool.js';
import type { createStoreDopplerCredentials, DopplerPerson } from './doppler-credential.js';
import {
  resolveSecretReference,
  type ProjectBuiltinSecret,
  type ProjectSecretSource,
} from './doppler-secret-reference.js';
import {
  DopplerSecretResolutionError,
  listDopplerProjectSecretNames,
} from './doppler-secret-resolver.js';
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
  /** The sources the references were resolved against; built-in secrets among them are
   *  recorded with their id and version. */
  sources?: readonly ProjectSecretSource[];
  /** The references delivered as placeholders, with the destinations each is bound to
   *  (ADR 0036); every other reference went out in plaintext. */
  placeholders?: readonly { reference: string; destinations: readonly string[] }[];
}) => Promise<void>;

/**
 * The Safe's placeholder operations (ADR 0036). `issue` sends the reference's source as
 * `release` does, and the value stays in the Safe; only the placeholder comes back.
 */
export interface SecretPlaceholderSafe {
  issue(
    bindings: readonly BrokeredHttpProjectBinding[],
    input: { reference: string; person: DopplerPerson; request: SecretPlaceholderIssue },
  ): Promise<SecretPlaceholderIssued>;
  renew(request: SecretPlaceholderRenew): Promise<SecretPlaceholderIssued>;
  revoke(request: SecretPlaceholderRevoke): Promise<void>;
  /** Throws unless the Safe offers the `placeholder` operation. */
  assertAvailable(): Promise<void>;
}

/**
 * Reads one built-in secret for a use (ADR 0035): its ciphertext and wrapped owner key,
 * which only the Safe can open. Refuses when the secret changed since `version` was
 * approved or the person may not use it.
 */
export type BuiltinSecretReader = (input: {
  projectId: string;
  secretId: string;
  /** The approved name, for messages; the record is looked up by id. */
  name: string;
  version: number;
  person: DopplerPerson;
}) => Promise<Omit<BuiltinSecretSource, 'reference' | 'storage'>>;

/** Shown to the agent as is, so it names only the reference the agent wrote. */
export function builtinSecretUnavailable(name: string, reason: string) {
  return new DopplerSecretResolutionError(
    `Secret \`${name}\` stored in Verity ${reason}. No secret value was exposed.`,
    'Doppler binding',
  );
}

/** Built-in secrets need the Safe; a local resolver has no way to open them. */
type BuiltinRelease = (input: {
  projectId: string;
  builtin: ProjectBuiltinSecret;
  person: DopplerPerson;
}) => Promise<Uint8Array>;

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

/** Resolves a reference (`NAME` or `project/config/NAME`) against the project's sources. */
function releaseReferencedSecret(
  resolveSecret: BrokeredSecretResolver,
  bindings: readonly BrokeredHttpProjectBinding[],
  input: { projectId: string; reference: string; person: DopplerPerson },
  releaseBuiltin?: BuiltinRelease,
): Promise<Uint8Array> {
  const { binding, builtin, name } = resolveSecretReference(bindings, input.reference);
  if (builtin !== undefined) {
    if (releaseBuiltin === undefined)
      return Promise.reject(builtinSecretUnavailable(name, 'needs the Secret Safe service'));
    return releaseBuiltin({ projectId: input.projectId, builtin, person: input.person });
  }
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
  /** Signed on a device for a protected secret (ADR 0038); only the Safe can check it. */
  deviceApproval?: DeviceSignedApproval;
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
    // In-process delivery has no Safe, so a built-in secret is refused here.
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
    readBuiltin: BuiltinSecretReader | undefined;
  },
) {
  if (input.transport !== undefined) {
    throw new Error('brokered HTTP through the Safe service does not accept a local transport');
  }
  // Validates the request first, so an invalid call never decrypts a token.
  const expectedHash = restrictedHttpRequestHash(input.request);
  const socketPath = await requireSafe(deps.socketPath, 'use-http');
  const references = [...new Set(brokeredHttpRequestAliases(input.request))];
  const person = { sessionId: input.sessionId, turnId: input.turnId };
  if (references.some((reference) => resolveSecretReference(input.bindings, reference).builtin))
    await requireBuiltinDelivery(socketPath);
  const tokens: Uint8Array[] = [];
  let secrets: SecretHttpSource[];
  try {
    const userId = await deps.dopplerPersonId(person);
    secrets = [];
    for (const reference of references) {
      const { binding, builtin, name } = resolveSecretReference(input.bindings, reference);
      if (builtin !== undefined) {
        if (deps.readBuiltin === undefined)
          throw builtinSecretUnavailable(name, 'needs the Secret Safe service');
        const stored = await deps.readBuiltin({
          projectId: input.projectId,
          secretId: builtin.secretId,
          name: builtin.name,
          version: builtin.version,
          person,
        });
        secrets.push({ reference, storage: 'builtin', ...stored });
        continue;
      }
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
      requireProtection: secrets.some((source) => 'storage' in source),
      ...(input.deviceApproval === undefined ? {} : { approval: input.deviceApproval }),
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

async function requireBuiltinDelivery(socketPath: string): Promise<void> {
  await requireSafe(socketPath, 'builtin');
  // Protection belongs to the Safe. A gateway without enforcement cannot
  // distinguish an unprotected secret from an already protected one.
  await requireSafe(socketPath, 'protected-delivery');
}

const SAFE_OPERATION_PURPOSE: Record<SecretSafeOperation, string> = {
  'use-http': 'perform brokered HTTP requests',
  release: 'release secrets for the trusted CLI and managed dev servers',
  builtin: 'use secrets stored in Verity',
  'public-key': 'accept new secrets stored in Verity',
  'hybrid-key': 'accept new secrets stored in Verity with post-quantum encryption',
  import: 'accept new secrets stored in Verity',
  reseal: 'change the usage rule for secrets stored in Verity',
  escrow: 'back up the key of secrets stored in Verity',
  placeholder: 'deliver secrets as placeholders bound to their destinations',
  'device-security-alerts': 'read Safe approval device security alerts',
  'device-removal-account': 'verify the signing account when removing approval devices',
  'device-approval': 'check approvals signed on a registered device',
  'protected-delivery': 'deliver built-in secrets with protection enforced on the connection',
  'secret-protection': 'enforce device-signed approvals for protected secrets',
  'emergency-stop': 'enforce project secret emergency stops',
  'secret-decoy': 'set up trap secrets that stop a project when an agent reaches for one',
};

/** Built-in storage also needs the Safe's master key, which a current gateway may lack. */
const BUILTIN_OPERATIONS: ReadonlySet<SecretSafeOperation> = new Set([
  'builtin',
  'public-key',
  'hybrid-key',
  'import',
  'reseal',
  'escrow',
  // The approval registry lives beside the master key and needs it.
  'device-approval',
  'device-removal-account',
  'device-security-alerts',
  'secret-protection',
  'protected-delivery',
  'emergency-stop',
  'secret-decoy',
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
  /** The hybrid import key (ADR 0037) with the Safe's proof for the app's challenge. */
  hybridImportKey(challenge: string): Promise<SafeHybridImportKeyAnswer>;
  protection?(
    input: Omit<Parameters<typeof accessSafeSecretProtection>[0], 'socketPath'>,
  ): ReturnType<typeof accessSafeSecretProtection>;
  /** Seals a value the app encrypted; `ownerKey` is the owner's stored data key, if any. */
  importValue(input: {
    binding: SafeImportBinding;
    envelope: SafeImportEnvelope;
    ownerKey?: WrappedOwnerKey | undefined;
    /** A protected secret's new value, signed on a registered device (ADR 0038). */
    approval?: DeviceSignedApproval | undefined;
  }): Promise<{ ownerKey: WrappedOwnerKey; sealed: SealedValue }>;
  reseal(input: {
    secret: BuiltinSecretSource['secret'];
    ownerKey: WrappedOwnerKey;
    nextOwner: SafeKeyOwner;
    nextOwnerKey?: WrappedOwnerKey | undefined;
  }): Promise<{ ownerKey: WrappedOwnerKey; sealed: SealedValue }>;
  /** Whether the Safe sets up trap secrets; asked quietly, as Verity does so on its own. */
  decoyAvailable?(): Promise<boolean>;
  /** Has the Safe create a trap secret and mark it as a canary (ADR 0038). */
  decoy?(
    input: Omit<Parameters<typeof createSafeDecoy>[0], 'socketPath'>,
  ): ReturnType<typeof createSafeDecoy>;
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
    hybridImportKey: async (challenge) => {
      const path = await requireSafe(socketPath, 'hybrid-key');
      try {
        return await readSafeHybridImportKey({ socketPath: path, challenge });
      } catch (error) {
        reportSafeFailure(error, path, 'hybrid-key');
        throw error;
      }
    },
    protection: async (input) => {
      const path = await requireSafe(socketPath, 'secret-protection');
      return accessSafeSecretProtection({ socketPath: path, ...input });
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
    ...(socketPath === undefined
      ? {}
      : {
          decoyAvailable: () =>
            assertSafeDecoyCapability(socketPath).then(
              () => true,
              () => false,
            ),
          decoy: async (input) => {
            const path = await requireSafe(socketPath, 'secret-decoy');
            return createSafeDecoy({ socketPath: path, ...input });
          },
        }),
    reseal: async (input) => {
      const path = await requireSafe(socketPath, 'reseal');
      try {
        return await resealSafeSecret({ socketPath: path, ...input });
      } catch (error) {
        reportSafeFailure(error, path, 'reseal');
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
  /** Reads built-in secrets; without it, a reference to one is refused. */
  readBuiltin?: BuiltinSecretReader,
) {
  // Values for the trusted CLI and managed dev servers still pass through the Server,
  // because they are delivered into the sandbox, but the Safe fetches them (ADR 0034).
  // A placeholder (ADR 0036) names the same source, and its value stays in the Safe.
  const dopplerSource = async ({
    person,
    connectionId,
    ...input
  }: Parameters<BrokeredSecretResolver>[0]): Promise<SecretReleaseSource> => {
    const token = await dopplerCredentialFor(
      await dopplerPersonId(person),
      input.projectId,
      connectionId,
      input,
    );
    try {
      // As for brokered HTTP, the token crosses the socket as a string (see above).
      return {
        dopplerProject: input.dopplerProject,
        dopplerConfig: input.dopplerConfig,
        secretName: input.secretName,
        token: Buffer.from(token.buffer, token.byteOffset, token.byteLength).toString('utf8'),
      };
    } finally {
      token.fill(0);
    }
  };
  const builtinSource = async (
    socketPath: string,
    { projectId, builtin, person }: Parameters<BuiltinRelease>[0],
  ): Promise<SecretReleaseSource> => {
    if (readBuiltin === undefined)
      throw builtinSecretUnavailable(builtin.name, 'needs the Secret Safe service');
    await requireBuiltinDelivery(socketPath);
    const stored = await readBuiltin({
      projectId,
      secretId: builtin.secretId,
      name: builtin.name,
      version: builtin.version,
      person,
    });
    return { storage: 'builtin', ...stored };
  };
  const release = async (
    projectId: string,
    socketPath: string,
    source: SecretReleaseSource,
  ): Promise<Uint8Array> => {
    try {
      return await releaseSecretValue({
        socketPath,
        projectId,
        source,
        requireProtection: 'storage' in source,
      });
    } catch (error) {
      reportSafeFailure(error, socketPath, 'release');
      throw error;
    }
  };
  const resolveSecret: BrokeredSecretResolver = async (input) => {
    const socketPath = await requireSafe(secretHttpSocketPath, 'release');
    return release(input.projectId, socketPath, await dopplerSource(input));
  };
  // Built-in values are opened by the Safe and released into the sandbox exactly like a
  // Doppler value; the Server only ever holds their ciphertext before that.
  const releaseBuiltin: BuiltinRelease | undefined =
    readBuiltin === undefined
      ? undefined
      : async (input) => {
          const socketPath = await requireSafe(secretHttpSocketPath, 'release');
          return release(input.projectId, socketPath, await builtinSource(socketPath, input));
        };
  const placeholders: SecretPlaceholderSafe = {
    issue: async (bindings, { person, request, reference }) => {
      const socketPath = await requireSafe(secretHttpSocketPath, 'placeholder');
      const { binding, builtin, name } = resolveSecretReference(bindings, reference);
      const source =
        builtin !== undefined
          ? await builtinSource(socketPath, { projectId: request.projectId, builtin, person })
          : await dopplerSource({
              projectId: request.projectId,
              connectionId: binding.connectionId,
              dopplerProject: binding.dopplerProject,
              dopplerConfig: binding.dopplerConfig,
              secretName: name,
              person,
            });
      try {
        return await issueSecretPlaceholder({
          socketPath,
          request,
          source,
          requireProtection: 'storage' in source,
        });
      } catch (error) {
        reportSafeFailure(error, socketPath, 'placeholder');
        throw error;
      }
    },
    renew: async (request) => {
      const socketPath = await requireSafe(secretHttpSocketPath, 'placeholder');
      return renewSecretPlaceholder({ socketPath, request });
    },
    // Not checked against `status` first: a revoke must still reach a Safe whose
    // capability check fails transiently, and an unknown placeholder revokes cleanly.
    revoke: async (request) => {
      if (secretHttpSocketPath === undefined) return;
      await revokeSecretPlaceholder({ socketPath: secretHttpSocketPath, request });
    },
    assertAvailable: async () => {
      await requireSafe(secretHttpSocketPath, 'placeholder');
    },
  };
  const recordUse: RecordSecretUse = async ({
    projectId,
    person,
    references,
    delivery,
    targetHost,
    sources,
    placeholders: delivered,
  }) => {
    if (references.length === 0) return;
    const unique = [...new Set(references)];
    const builtinSecrets =
      sources === undefined
        ? []
        : unique.flatMap((reference) => {
            const { builtin } = resolveSecretReference(sources, reference);
            return builtin === undefined
              ? []
              : [{ reference, secretId: builtin.secretId, version: builtin.version }];
          });
    const userId = await dopplerPersonId(person);
    await audit.append({
      projectId,
      kind: 'secret_used',
      aliases: [],
      providerBindings: [],
      usage: {
        references: unique,
        delivery,
        ...(targetHost === undefined ? {} : { targetHost }),
        ...(builtinSecrets.length === 0 ? {} : { builtinSecrets }),
        ...(delivered === undefined || delivered.length === 0
          ? {}
          : {
              placeholders: delivered.map(({ reference, destinations }) => ({
                reference,
                destinations: [...destinations],
              })),
            }),
      },
      ...(userId === null ? {} : { actorHash: createHash('sha256').update(userId).digest('hex') }),
      recordedAt: new Date().toISOString(),
    });
  };
  const signedSources = async (
    socketPath: string,
    projectId: string,
    bindings: readonly ProjectSecretSource[],
    person: DopplerPerson,
    deliveries: readonly SignedCliDelivery[],
    what: string,
  ) => {
    const sources = [];
    for (const delivery of deliveries) {
      const { builtin, name } = resolveSecretReference(bindings, delivery.reference);
      // The Safe signs and serves a protected run only when it holds every secret.
      if (builtin === undefined)
        throw new DopplerSecretResolutionError(
          `Secret \`${name}\` is not stored in Verity, so it cannot share a ${what} with a ` +
            'protected secret. Nothing ran and no secret value was exposed.',
          'Doppler binding',
        );
      const source = {
        reference: delivery.reference,
        ...(await builtinSource(socketPath, { projectId, builtin, person })),
      };
      sources.push(
        delivery.delivery === 'placeholder'
          ? { delivery: delivery.delivery, source, placeholder: delivery.placeholder }
          : { delivery: delivery.delivery, source },
      );
    }
    return sources;
  };
  const releaseDevServer: SignedDevServerRelease = async ({
    bindings,
    person,
    deliveries,
    ...input
  }) => {
    const socketPath = await requireSafe(secretHttpSocketPath, SAFE_DEVICE_APPROVAL_OPERATION);
    const sources = await signedSources(
      socketPath,
      input.projectId,
      bindings,
      person,
      deliveries,
      'dev server',
    );
    try {
      return await releaseSafeDevServerSecrets({ socketPath, ...input, deliveries: sources });
    } catch (error) {
      reportSafeFailure(error, socketPath, SAFE_DEVICE_APPROVAL_OPERATION);
      throw error;
    }
  };
  const releaseCli: SignedCliRelease = async ({ bindings, person, deliveries, ...input }) => {
    const socketPath = await requireSafe(secretHttpSocketPath, SAFE_DEVICE_APPROVAL_OPERATION);
    const sources = await signedSources(
      socketPath,
      input.projectId,
      bindings,
      person,
      deliveries,
      'command',
    );
    try {
      return await releaseSafeCliSecrets({ socketPath, ...input, deliveries: sources });
    } catch (error) {
      reportSafeFailure(error, socketPath, SAFE_DEVICE_APPROVAL_OPERATION);
      throw error;
    }
  };
  return {
    ...createLocalSecretAccess(resolveSecret, recordUse, releaseBuiltin),
    releaseCli,
    releaseDevServer,
    placeholders,
    useHttp: (input: UseHttpInput) =>
      useHttpViaSafe(input, {
        socketPath: secretHttpSocketPath,
        dopplerCredentialFor,
        dopplerPersonId,
        readBuiltin,
      }),
  };
}

export function createLocalSecretAccess(
  resolveSecret: BrokeredSecretResolver,
  recordUse?: RecordSecretUse,
  releaseBuiltin?: BuiltinRelease,
) {
  return {
    useHttp: (input: UseHttpInput) => useHttpSecret({ ...input, resolveSecret }),
    release: (
      bindings: Parameters<typeof releaseReferencedSecret>[1],
      input: Parameters<typeof releaseReferencedSecret>[2],
    ) => releaseReferencedSecret(resolveSecret, bindings, input, releaseBuiltin),
    recordUse,
  };
}

export type SecretAccess = ReturnType<typeof createLocalSecretAccess>;

/** One secret of a signed command, in request order: its value or a placeholder for it. */
type SignedCliDelivery =
  | { reference: string; delivery: 'plaintext' }
  | { reference: string; delivery: 'placeholder'; placeholder: SecretPlaceholderIssue };

/**
 * Releases every secret of a command a registered device signed for (ADR 0038), in one
 * exchange: the Safe checks the statement against the request and the deliveries, and
 * returns each value or issues each placeholder. Only built-in secrets can be signed for.
 */
export type SignedCliRelease = (input: {
  projectId: string;
  bindings: readonly ProjectSecretSource[];
  person: DopplerPerson;
  request: TrustedCliRequest;
  deliveries: readonly SignedCliDelivery[];
  approval: DeviceSignedApproval;
}) => Promise<
  readonly (
    { delivery: 'plaintext'; value: string } | { delivery: 'placeholder'; placeholder: string }
  )[]
>;

/** The dev-server counterpart of {@link SignedCliRelease}, with the start's request. */
export type SignedDevServerRelease = (
  input: Omit<Parameters<SignedCliRelease>[0], 'request'> & {
    request: ManagedDevServerApprovalRequest;
  },
) => ReturnType<SignedCliRelease>;

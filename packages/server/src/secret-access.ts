import { createHash } from 'node:crypto';
import type { BrokeredHttpProjectBinding } from './brokered-http-tool.js';
import type { createStoreDopplerCredentials, DopplerPerson } from './doppler-credential.js';
import { resolveSecretReference } from './doppler-secret-reference.js';
import {
  resolveDopplerProjectSecret,
  listDopplerProjectSecretNames,
} from './doppler-secret-resolver.js';
import {
  createRestrictedHttpJsonConnector,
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

function useHttpSecret({
  request,
  projectId,
  sessionId,
  turnId,
  bindings,
  resolveSecret,
  transport,
  consumeApproval,
}: {
  request: RestrictedHttpJsonRequest;
  projectId: string;
  sessionId: string;
  turnId: string;
  bindings: readonly BrokeredHttpProjectBinding[];
  resolveSecret: BrokeredSecretResolver;
  transport: RestrictedHttpJsonTransport;
  consumeApproval: (requestHash: string) => Promise<boolean>;
}) {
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

export function createSecretAccess(
  dopplerCredentialFor: ReturnType<typeof createStoreDopplerCredentials>,
  dopplerPersonId: (person: DopplerPerson) => Promise<string | null>,
  audit: SecretAuditLog,
) {
  const resolveSecret: BrokeredSecretResolver = async ({ person, connectionId, ...input }) => {
    const token = await dopplerCredentialFor(
      await dopplerPersonId(person),
      input.projectId,
      connectionId,
      input,
    );
    try {
      return await resolveDopplerProjectSecret({ ...input, token });
    } finally {
      token.fill(0);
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
  return createLocalSecretAccess(resolveSecret, recordUse);
}

export function createLocalSecretAccess(
  resolveSecret: BrokeredSecretResolver,
  recordUse?: RecordSecretUse,
) {
  return {
    useHttp: (input: Omit<Parameters<typeof useHttpSecret>[0], 'resolveSecret'>) =>
      useHttpSecret({ ...input, resolveSecret }),
    release: (
      bindings: Parameters<typeof releaseReferencedSecret>[1],
      input: Parameters<typeof releaseReferencedSecret>[2],
    ) => releaseReferencedSecret(resolveSecret, bindings, input),
    recordUse,
  };
}

export type SecretAccess = ReturnType<typeof createLocalSecretAccess>;

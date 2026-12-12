import { ManagedDevServerError } from './managed-dev-server-error.js';
import { originalSandboxUser } from './project-sandbox.js';
import type { DopplerPerson } from './doppler-credential.js';
import type { SecretAccess, SignedDevServerRelease } from './secret-access.js';
import { SafeApprovalRefusedError } from '@verity/vault';
import type {
  DeviceSignedApproval,
  ManagedDevServerApprovalRequest,
} from '@verity/secret-contracts';
import {
  ManagedDevServerApprovalNeededError,
  approvalSpent,
  managedDevServerApprovalRequest,
  type ManagedDevServerDeviceApproval,
  type ManagedDevServerRun,
} from './managed-dev-server-device-approval.js';
import { DopplerSecretResolutionError } from './doppler-secret-resolver.js';
import { assertBuiltinSnapshotUsage, listProjectSecretSources } from './project-secret-sources.js';
import { PreviewShareConflictError } from './preview-network-policy.js';
import { createHash } from 'node:crypto';
import type { ManagedServerProviderSnapshot } from '@verity/events';
import type { ManagedDevServerManagerOptions } from './managed-dev-server-manager.js';
import {
  normalizeManagedDevServerSecretBindings,
  type ManagedDevServerSecretBinding,
  type ManagedDevServerInstanceRecord,
  type ManagedDevServerRecord,
  type EventStore,
} from '@verity/store';
import { referencedSnapshot, type BrokeredHttpProjectBinding } from './brokered-http-tool.js';
import type { ManagedDevServerPlaceholders } from './managed-dev-server-placeholders.js';
import {
  SecretPlaceholderUnavailableError,
  type SecretPlaceholderDelivery,
} from './trusted-cli-placeholders.js';
import {
  createSecretDestinationPolicy,
  type SecretDestinationPolicy,
} from './secret-destination-policy.js';
import {
  plaintextReferencesOf,
  secretDelivery,
  type SecretDeliveryEntry,
} from './secret-run-delivery.js';

type DisplayableDopplerBinding = BrokeredHttpProjectBinding & {
  connectionLabel?: string;
  workplaceSlug?: string;
};

function displayText(text: string, limit: number): string {
  return text
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .trim()
    .slice(0, limit);
}

/** How a built-in secret appears among a managed server's sources. The shape stays the
 *  Doppler one, so apps that predate built-in secrets still show it legibly. */
const BUILTIN_SOURCE_CONNECTION_ID = 'verity-safe';
const BUILTIN_SOURCE_LABEL = 'Stored in Verity';

/** A provider snapshot with how each secret reaches the server (ADR 0036). */
export type ManagedDeliverySnapshot = ManagedServerProviderSnapshot & {
  secretDelivery?: SecretDeliveryEntry[];
};

/** The authority of a server whose approval lets it receive plaintext (ADR 0036). */
export const MANAGED_PLAINTEXT_AUTHORITY_PREFIX = 'managed-doppler-v2:';

/** The snapshot shown during approval and checked again against the actual secret sources.
 *  A snapshot of Doppler bindings alone hashes as it did before built-in secrets, so
 *  approvals given then stay valid. With `delivery`, the secrets that go out in plaintext
 *  are part of it under their own prefix, so an approval given without the plaintext
 *  warning never covers them; a server with placeholders only keeps its authority. */
export function managedDevServerProviderSnapshot(
  projectBindings: readonly DisplayableDopplerBinding[],
  secretBindings: readonly ManagedDevServerSecretBinding[],
  delivery?: readonly SecretDeliveryEntry[],
) {
  const references = secretBindings.map((entry) => entry.secretAlias);
  const plaintext = plaintextReferencesOf(delivery ?? []);
  const snapshot = referencedSnapshot(projectBindings, references, plaintext);
  const authority =
    (plaintext.length > 0 ? MANAGED_PLAINTEXT_AUTHORITY_PREFIX : 'managed-doppler-v1:') +
    createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  const details = new Map(projectBindings.map((binding) => [binding.id, binding]));
  const sources = snapshot.bindings.map((binding) => {
    if ('storage' in binding)
      return {
        project: 'Verity',
        config: displayText(binding.name, 200) || '(unnamed)',
        connectionId: BUILTIN_SOURCE_CONNECTION_ID,
        connectionLabel: BUILTIN_SOURCE_LABEL,
      };
    const connected = details.get(binding.bindingId);
    const label = displayText(
      (connected && 'connectionLabel' in connected ? connected.connectionLabel : '') ?? '',
      80,
    );
    const workplace = displayText(
      (connected && 'workplaceSlug' in connected ? connected.workplaceSlug : '') ?? '',
      200,
    );
    return {
      project: displayText(binding.dopplerProject, 200) || '(unnamed)',
      config: displayText(binding.dopplerConfig, 200) || '(unnamed)',
      connectionId: binding.connectionId,
      ...(label ? { connectionLabel: label } : {}),
      ...(workplace ? { workplaceSlug: workplace } : {}),
    };
  });
  const doppler = snapshot.bindings.flatMap((binding) => ('storage' in binding ? [] : [binding]));
  const primary = doppler.find((binding) => binding.includesBareReference) ?? doppler[0];
  return {
    sources,
    provider: 'doppler' as const,
    project: primary?.dopplerProject ?? sources[0]!.project,
    config: primary?.dopplerConfig ?? sources[0]!.config,
    authority,
    ...(delivery === undefined ? {} : { secretDelivery: [...delivery] }),
  };
}

/** The snapshot with each secret's delivery, from the destinations stored now. */
export async function managedDevServerDeliverySnapshot(
  policy: Pick<SecretDestinationPolicy, 'destinationsOf'>,
  projectBindings: readonly DisplayableDopplerBinding[],
  secretBindings: readonly ManagedDevServerSecretBinding[],
) {
  const references = secretBindings.map((entry) => entry.secretAlias);
  const delivery = await secretDelivery(policy, projectBindings, references);
  return managedDevServerProviderSnapshot(projectBindings, secretBindings, delivery);
}

/** Splits a snapshot for the app: the delivery stands beside it, so an approval that
 *  echoes the snapshot back carries only what the approve route accepts. */
export function managedSnapshotView(snapshot: ManagedDeliverySnapshot | null) {
  if (snapshot === null) return { providerSnapshot: null };
  const { secretDelivery: delivery, ...providerSnapshot } = snapshot;
  return { providerSnapshot, ...(delivery === undefined ? {} : { secretDelivery: delivery }) };
}

/** A released value as the server's environment carries it. */
function secretText(raw: Uint8Array): string {
  const value = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  if (!value.length || value.includes('\0') || raw.length > 65536)
    throw new Error('invalid secret');
  return value;
}

/** Fresh project-bound resolution; buffers are consumed and never retained in registration. */
export function createManagedDevServerSecretResolver(options: {
  getProjectBindings(projectId: string): Promise<readonly BrokeredHttpProjectBinding[]>;
  secretAccess: Pick<SecretAccess, 'release' | 'recordUse'> & {
    releaseDevServer?: SignedDevServerRelease;
  };
  /** Secrets with destinations go out as placeholders, never as values (ADR 0036). */
  placeholders: Pick<ManagedDevServerPlaceholders, 'deliver' | 'release'> &
    Partial<Pick<ManagedDevServerPlaceholders, 'deliverSigned'>>;
  /** Device-signed approvals of protected secrets (ADR 0038); absent without a Safe. */
  deviceApproval?: Pick<ManagedDevServerDeviceApproval, 'forStart' | 'refused'>;
  /** Which secrets go out in plaintext; the approval names exactly those (ADR 0036). */
  destinations: Pick<SecretDestinationPolicy, 'destinationsOf'>;
  authorizeBuiltinSnapshot?: (
    projectId: string,
    snapshot: ReturnType<typeof referencedSnapshot>,
    person: DopplerPerson,
  ) => Promise<'execute' | 'code' | undefined>;
}) {
  /** `startedBy` is the person whose Doppler connection resolves the secrets: who
   *  started the server, also when it is recovered later (ADR 0023 §3). */
  return async (
    projectId: string,
    bindings: readonly ManagedDevServerSecretBinding[],
    approvedAuthority: string,
    startedBy: string | null,
    instanceId: string,
    /** What the start runs, which a device-signed approval names. */
    run?: ManagedDevServerRun,
  ) => {
    const normalized = normalizeManagedDevServerSecretBindings(bindings);
    const buffers: Uint8Array[] = [];
    try {
      const authorityOf = async (sources: readonly BrokeredHttpProjectBinding[]) =>
        (await managedDevServerDeliverySnapshot(options.destinations, sources, normalized))
          .authority;
      const projectBindings = await options.getProjectBindings(projectId);
      const snapshot = await managedDevServerDeliverySnapshot(
        options.destinations,
        projectBindings,
        normalized,
      );
      const used = snapshot.authority;
      if (approvedAuthority !== used) throw new Error('provider binding changed');
      const plaintext = new Set(plaintextReferencesOf(snapshot.secretDelivery ?? []));
      await options.authorizeBuiltinSnapshot?.(
        projectId,
        referencedSnapshot(
          projectBindings,
          normalized.map(({ secretAlias }) => secretAlias),
        ),
        { userId: startedBy },
      );
      const signedRequest =
        run === undefined || options.deviceApproval === undefined
          ? undefined
          : managedDevServerApprovalRequest(run, normalized, snapshot.secretDelivery);
      const approval =
        signedRequest === undefined
          ? undefined
          : await options.deviceApproval!.forStart(projectId, signedRequest);
      const placeholderInput = {
        projectId,
        instanceId,
        startedBy,
        bindings: projectBindings,
        references: normalized.map(({ secretAlias }) => secretAlias),
      };
      if (approval !== undefined) {
        const released = await releaseSigned(placeholderInput, signedRequest!, approval);
        await finish(released.delivery.delivered);
        return released.secrets;
      }
      // Before any value is released: a reference with destinations is never released.
      const delivery = await options.placeholders.deliver(placeholderInput);
      const secrets: { env: string; value: string }[] = [];
      for (const entry of normalized) {
        const placeholder = delivery.placeholders.get(entry.secretAlias);
        if (placeholder !== undefined) {
          secrets.push({ env: entry.env, value: placeholder });
          continue;
        }
        // Only a value the approval named as plaintext is ever released.
        if (!plaintext.has(entry.secretAlias)) throw new Error('provider binding changed');
        const raw = await options.secretAccess.release(projectBindings, {
          projectId,
          reference: entry.secretAlias,
          person: { userId: startedBy },
        });
        buffers.push(raw);
        secrets.push({ env: entry.env, value: secretText(raw) });
      }
      await finish(delivery.delivered);
      return secrets;

      async function finish(delivered: SecretPlaceholderDelivery['delivered']) {
        if ((await authorityOf(await options.getProjectBindings(projectId))) !== used)
          throw new Error('provider binding changed');
        await options.secretAccess.recordUse?.({
          projectId,
          person: { userId: startedBy },
          references: normalized.map((entry) => entry.secretAlias),
          delivery: 'dev-server',
          sources: projectBindings,
          ...(delivered.length > 0 ? { placeholders: delivered } : {}),
        });
        if (
          options.secretAccess.recordUse !== undefined &&
          (await authorityOf(await options.getProjectBindings(projectId))) !== used
        )
          throw new Error('provider binding changed');
      }

      /** A start a registered device signed for: one exchange with the Safe returns
       *  every value and issues every placeholder (ADR 0038). */
      async function releaseSigned(
        input: Parameters<ManagedDevServerPlaceholders['deliverSigned']>[0],
        request: ManagedDevServerApprovalRequest,
        signed: DeviceSignedApproval,
      ) {
        const releaseDevServer = options.secretAccess.releaseDevServer;
        const deliverSigned = options.placeholders.deliverSigned;
        if (releaseDevServer === undefined || deliverSigned === undefined)
          throw new ManagedDevServerApprovalNeededError(
            'This server cannot start dev servers with protected secrets. No server was started.',
          );
        let released: Awaited<ReturnType<SignedDevServerRelease>> = [];
        const delivery = await deliverSigned(input, async (requests) => {
          // Destinations changed since the approval: the statement no longer covers the
          // start. The Safe would refuse it and so spend an approval still good for the
          // configuration it names.
          const sorted = (list: readonly string[]) => JSON.stringify([...list].sort());
          if (
            request.secretBindings.some((signedBinding) => {
              const placeholder = requests.get(signedBinding.secretAlias);
              return signedBinding.delivery === 'placeholder'
                ? placeholder === undefined ||
                    sorted(placeholder.destinations) !== sorted(signedBinding.destinations)
                : placeholder !== undefined;
            })
          )
            throw new ManagedDevServerApprovalNeededError(
              'Where its secrets go changed since the approval. Approve again. No server was ' +
                'started.',
            );
          const deliveries = request.secretBindings.map(({ secretAlias: reference }) => {
            const placeholder = requests.get(reference);
            if (placeholder !== undefined)
              return { reference, delivery: 'placeholder' as const, placeholder };
            // Only a value the approval named as plaintext is ever released.
            if (!plaintext.has(reference)) throw new Error('provider binding changed');
            return { reference, delivery: 'plaintext' as const };
          });
          released = await releaseDevServer({
            projectId,
            bindings: projectBindings,
            person: { userId: startedBy },
            request,
            deliveries,
            approval: signed,
          }).catch(async (error: unknown) => {
            if (error instanceof SafeApprovalRefusedError && approvalSpent(error.reason))
              await options.deviceApproval!.refused(request.serverId, signed);
            if (error instanceof SafeApprovalRefusedError)
              throw new ManagedDevServerApprovalNeededError(
                approvalSpent(error.reason)
                  ? `The Secret Safe refused the approval for this start (${error.reason}). ` +
                      'Approve again. No server was started.'
                  : // The approval still holds, such as during a stop; this start could not use it.
                    `The Secret Safe could not use the approval right now (${error.reason}). ` +
                      'Try again. No server was started.',
              );
            throw error;
          });
          // Matched by position below: a reply of another shape must not shift a value.
          if (
            released.length !== deliveries.length ||
            released.some((entry, index) => entry.delivery !== deliveries[index]!.delivery)
          )
            throw new Error('unexpected Safe release');
          return released.flatMap((entry, index) =>
            entry.delivery === 'placeholder'
              ? [[deliveries[index]!.reference, entry.placeholder] as const]
              : [],
          );
        });
        const values = released.map((entry, index) => {
          const env = request.secretBindings[index]!.env;
          if (entry.delivery === 'placeholder') return { env, value: entry.placeholder };
          const raw = Buffer.from(entry.value, 'base64');
          // Zeroed in `finally` even when a later value turns out unusable.
          buffers.push(raw);
          return { env, value: secretText(raw) };
        });
        return { delivery, secrets: values };
      }
    } catch (error) {
      await options.placeholders.release(instanceId);
      // Says what is missing, which the person can fix; it never carries a value.
      if (
        error instanceof SecretPlaceholderUnavailableError ||
        error instanceof ManagedDevServerApprovalNeededError
      )
        throw error;
      // eslint-disable-next-line preserve-caught-error -- a resolver error can carry provider diagnostics, which must not reach the stored server detail.
      throw new Error('Could not resolve managed server secrets. No server was started.');
    } finally {
      for (const buffer of buffers) buffer.fill(0);
    }
  };
}

type ManagedRunStore = Pick<
  EventStore,
  'projectDopplerBindings' | 'managedDevServers' | 'secretDestinations'
> &
  Parameters<typeof assertBuiltinSnapshotUsage>[0];

/** A running process may expose only the authority used to resolve its own secrets. */
export async function managedRunProviderCurrent(
  store: ManagedRunStore,
  instance: ManagedDevServerInstanceRecord,
): Promise<boolean | undefined> {
  if (instance.lastRunSecretBindings.length === 0) return true;
  const authority = instance.lastRunProviderAuthority;
  if (!authority) return false;
  let bindings;
  try {
    if (authority !== (await store.managedDevServers.approvedProviderAuthority(instance.serverId)))
      return false;
    bindings = await listProjectSecretSources(store, instance.projectId);
  } catch {
    return undefined;
  }
  let snapshot;
  try {
    const current = await managedDevServerDeliverySnapshot(
      createSecretDestinationPolicy(store),
      bindings,
      instance.lastRunSecretBindings,
    );
    if (authority !== current.authority) return false;
    snapshot = referencedSnapshot(
      bindings,
      instance.lastRunSecretBindings.map(({ secretAlias }) => secretAlias),
    );
  } catch {
    return false;
  }
  try {
    const required = await assertBuiltinSnapshotUsage(
      store,
      instance.projectId,
      snapshot,
      instance.lastRunUserId,
    );
    if (!required) return true;
    const runner = instance.lastRunUserId ?? (await originalSandboxUser(store, instance.projectId));
    return (await store.managedDevServers.get(instance.serverId))?.approvedBy === runner;
  } catch (error) {
    return error instanceof DopplerSecretResolutionError ? false : undefined;
  }
}

/** Secret-bearing processes can write their environment to their own logs. */
export async function assertManagedLogReader(
  store: Pick<EventStore, 'projectSandboxes'>,
  instance: ManagedDevServerInstanceRecord,
  requester: string,
): Promise<void> {
  if (instance.lastRunSecretBindings.length === 0) return;
  const runner = instance.lastRunUserId ?? (await originalSandboxUser(store, instance.projectId));
  if (requester !== runner)
    throw new ManagedDevServerError('Only the person who ran this server can read its logs.', 403);
}

export class ManagedPreviewAuthorityError extends PreviewShareConflictError {}

export async function managedPreviewInstance(
  store: EventStore,
  input: {
    managedInstanceId?: string | null | undefined;
    sessionId?: string | null | undefined;
    requestedBy?: string;
  },
) {
  if (!input.managedInstanceId) return undefined;
  const instance = await store.managedDevServers.getInstance(input.managedInstanceId);
  if (!instance || instance.sessionId !== input.sessionId || instance.state !== 'running')
    throw new ManagedPreviewAuthorityError('managed server is not running in this session');
  const current = await managedRunProviderCurrent(store, instance);
  if (current === undefined)
    throw new ManagedPreviewAuthorityError('Doppler access could not be verified. Try again.');
  if (!current)
    throw new ManagedPreviewAuthorityError(
      'Doppler access changed. Review and restart the managed server.',
    );
  if (input.requestedBy !== undefined && instance.lastRunSecretBindings.length > 0) {
    try {
      const sources = await listProjectSecretSources(store, instance.projectId);
      const references = instance.lastRunSecretBindings.map(({ secretAlias }) => secretAlias);
      await assertBuiltinSnapshotUsage(
        store,
        instance.projectId,
        referencedSnapshot(sources, references),
        input.requestedBy,
      );
    } catch (error) {
      if (error instanceof DopplerSecretResolutionError)
        throw new ManagedPreviewAuthorityError(
          'You cannot publish a preview that uses these secrets.',
        );
      throw error;
    }
  }
  return instance;
}

export async function managedRunApproved(
  store: ManagedRunStore,
  instance: ManagedDevServerInstanceRecord,
): Promise<boolean> {
  return !!(
    instance.state === 'running' &&
    instance.lastRunCommand &&
    instance.lastRunWorkdir &&
    (await store.managedDevServers
      .isApproved(
        instance.serverId,
        instance.lastRunCommand,
        instance.lastRunWorkdir,
        instance.lastRunSecretBindings,
      )
      .catch(() => false)) &&
    (await managedRunProviderCurrent(store, instance))
  );
}

export async function currentManagedProviderSnapshot(
  options: Pick<ManagedDevServerManagerOptions, 'providerSnapshot'>,
  projectId: string,
  bindings: readonly ManagedDevServerSecretBinding[],
): Promise<ManagedDeliverySnapshot | null> {
  if (bindings.length === 0) return null;
  try {
    return (await options.providerSnapshot?.(projectId, bindings)) ?? null;
  } catch {
    return null;
  }
}

export async function managedProviderApproved(
  options: Pick<ManagedDevServerManagerOptions, 'providerSnapshot' | 'store'>,
  entry: ManagedDevServerRecord,
  snapshot?: ManagedServerProviderSnapshot | null,
): Promise<boolean> {
  if (entry.secretBindings.length === 0) return true;
  const current =
    snapshot === undefined
      ? await currentManagedProviderSnapshot(options, entry.projectId, entry.secretBindings)
      : snapshot;
  return (
    current?.authority !== undefined &&
    current.authority ===
      (await options.store.managedDevServers
        .approvedProviderAuthority(entry.id)
        .catch(() => undefined))
  );
}

export async function approvedManagedRunAuthority(
  store: Pick<EventStore, 'managedDevServers' | 'projectSandboxes'>,
  instance: ManagedDevServerInstanceRecord,
  queued: boolean,
  person: string | null,
  builtinRule?: 'execute' | 'code',
): Promise<string | undefined> {
  const approval = await store.managedDevServers.approvedProviderAuthority(instance.serverId);
  if (queued && approval !== instance.lastRunProviderAuthority) return undefined;
  if (!queued && builtinRule === undefined) return approval;
  const runner = builtinRule
    ? (person ?? (await originalSandboxUser(store, instance.projectId)))
    : person;
  return runner === null ||
    (await store.managedDevServers.get(instance.serverId))?.approvedBy === runner
    ? approval
    : undefined;
}

export function priorManagedSandbox(
  instance: ManagedDevServerInstanceRecord,
  queuedUserId: string | null,
): string | null {
  return (
    instance.previousRunSandboxUserId ??
    (instance.lastRunCommand && instance.lastRunUserId !== queuedUserId
      ? (instance.lastRunUserId ?? '')
      : null)
  );
}

import { ManagedDevServerError } from './managed-dev-server-error.js';
import { originalSandboxUser } from './project-sandbox.js';
import type { DopplerPerson } from './doppler-credential.js';
import type { SecretAccess } from './secret-access.js';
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
import { SecretPlaceholderUnavailableError } from './trusted-cli-placeholders.js';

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

/** The snapshot shown during approval and checked again against the actual secret sources.
 *  A snapshot of Doppler bindings alone hashes as it did before built-in secrets, so
 *  approvals given then stay valid. */
export function managedDevServerProviderSnapshot(
  projectBindings: readonly DisplayableDopplerBinding[],
  secretBindings: readonly ManagedDevServerSecretBinding[],
) {
  const references = secretBindings.map((entry) => entry.secretAlias);
  const snapshot = referencedSnapshot(projectBindings, references);
  const authority =
    'managed-doppler-v1:' + createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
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
  };
}

/** Fresh project-bound resolution; buffers are consumed and never retained in registration. */
export function createManagedDevServerSecretResolver(options: {
  getProjectBindings(projectId: string): Promise<readonly BrokeredHttpProjectBinding[]>;
  secretAccess: Pick<SecretAccess, 'release' | 'recordUse'>;
  /** Secrets with destinations go out as placeholders, never as values (ADR 0036). */
  placeholders: Pick<ManagedDevServerPlaceholders, 'deliver' | 'release'>;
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
  ) => {
    const normalized = normalizeManagedDevServerSecretBindings(bindings);
    const buffers: Uint8Array[] = [];
    try {
      const projectBindings = await options.getProjectBindings(projectId);
      const used = managedDevServerProviderSnapshot(projectBindings, normalized).authority;
      if (approvedAuthority !== used) throw new Error('provider binding changed');
      await options.authorizeBuiltinSnapshot?.(
        projectId,
        referencedSnapshot(
          projectBindings,
          normalized.map(({ secretAlias }) => secretAlias),
        ),
        { userId: startedBy },
      );
      // Before any value is released: a reference with destinations is never released.
      const delivery = await options.placeholders.deliver({
        projectId,
        instanceId,
        startedBy,
        bindings: projectBindings,
        references: normalized.map(({ secretAlias }) => secretAlias),
      });
      const secrets: { env: string; value: string }[] = [];
      for (const entry of normalized) {
        const placeholder = delivery.placeholders.get(entry.secretAlias);
        if (placeholder !== undefined) {
          secrets.push({ env: entry.env, value: placeholder });
          continue;
        }
        const raw = await options.secretAccess.release(projectBindings, {
          projectId,
          reference: entry.secretAlias,
          person: { userId: startedBy },
        });
        buffers.push(raw);
        const value = new TextDecoder('utf-8', { fatal: true }).decode(raw);
        if (!value.length || value.includes('\0') || raw.length > 65536)
          throw new Error('invalid secret');
        secrets.push({ env: entry.env, value });
      }
      const current = await options.getProjectBindings(projectId);
      if (managedDevServerProviderSnapshot(current, normalized).authority !== used)
        throw new Error('provider binding changed');
      await options.secretAccess.recordUse?.({
        projectId,
        person: { userId: startedBy },
        references: normalized.map((entry) => entry.secretAlias),
        delivery: 'dev-server',
        sources: projectBindings,
        ...(delivery.delivered.length > 0 ? { placeholders: delivery.delivered } : {}),
      });
      if (
        options.secretAccess.recordUse !== undefined &&
        managedDevServerProviderSnapshot(await options.getProjectBindings(projectId), normalized)
          .authority !== used
      )
        throw new Error('provider binding changed');
      return secrets;
    } catch (error) {
      await options.placeholders.release(instanceId);
      // Says what is missing, which the person can fix; it never carries a value.
      if (error instanceof SecretPlaceholderUnavailableError) throw error;
      // eslint-disable-next-line preserve-caught-error -- a resolver error can carry provider diagnostics, which must not reach the stored server detail.
      throw new Error('Could not resolve managed server secrets. No server was started.');
    } finally {
      for (const buffer of buffers) buffer.fill(0);
    }
  };
}

type ManagedRunStore = Pick<EventStore, 'projectDopplerBindings' | 'managedDevServers'> &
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
    if (
      authority !==
      managedDevServerProviderSnapshot(bindings, instance.lastRunSecretBindings).authority
    )
      return false;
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
): Promise<ManagedServerProviderSnapshot | null> {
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

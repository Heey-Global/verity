import type { EventStore, SafeSecretRow } from '@verity/store';

import type { BrokeredDopplerBinding } from './brokered-doppler-binding.js';
import type { DopplerPerson } from './doppler-credential.js';
import { personForCredential, PersonlessTurnRefusedError } from './personless-credential.js';
import { builtinSecretUnavailable, type BuiltinSecretReader } from './secret-access.js';
import {
  BUILTIN_SOURCE_PREFIX,
  type ProjectBuiltinSecret,
  type ProjectDopplerBinding,
} from './doppler-secret-reference.js';

type BuiltinSecretUsageStore = Pick<
  EventStore,
  'safeSecrets' | 'hasProjectPermission' | 'projectSandboxes' | 'projectTeam'
>;

/** Only recognized rule and owner combinations can resolve to Safe values. */
export function builtinSecretSources(
  rows: readonly Pick<SafeSecretRow, 'id' | 'name' | 'version' | 'owner' | 'usage'>[],
): ProjectBuiltinSecret[] {
  return rows.map((row) => ({
    storage: 'builtin',
    id: `${BUILTIN_SOURCE_PREFIX}${row.id}`,
    secretId: row.id,
    name: row.name,
    version: row.version,
    usable:
      (row.owner.kind === 'project' && (row.usage === 'code' || row.usage === 'everyone')) ||
      (row.owner.kind === 'person' && row.usage === 'owner'),
    ...(row.owner.kind === 'person' ? { ownerId: row.owner.personId } : {}),
  }));
}

/** A project's secret sources: its built-in secrets, then its Doppler bindings as stored. */
export async function listProjectSecretSources<Binding extends ProjectDopplerBinding>(
  store: {
    projectDopplerBindings: { list(projectId: string): Promise<Binding[]> };
    safeSecrets: Pick<EventStore['safeSecrets'], 'list'>;
  },
  projectId: string,
): Promise<(Binding | ProjectBuiltinSecret)[]> {
  const [bindings, secrets] = await Promise.all([
    store.projectDopplerBindings.list(projectId),
    store.safeSecrets.list(projectId),
  ]);
  return [...builtinSecretSources(secrets), ...bindings];
}

async function authorizedBuiltinSecret(
  store: BuiltinSecretUsageStore,
  projectId: string,
  binding: { secretId: string; name: string; version: number },
  actorId: string | null,
) {
  const row = await store.safeSecrets.get(projectId, binding.secretId);
  if (!row) throw builtinSecretUnavailable(binding.name, 'was deleted after approval');
  if (row.usage === 'owner' && (row.owner.kind !== 'person' || row.owner.personId !== actorId))
    throw builtinSecretUnavailable(binding.name, 'is unavailable to this person');
  if (row.version !== binding.version)
    throw builtinSecretUnavailable(binding.name, 'changed after approval; submit it again');
  let userId: string;
  try {
    userId = await personForCredential(store, projectId, actorId);
  } catch (error) {
    if (error instanceof PersonlessTurnRefusedError)
      throw builtinSecretUnavailable(binding.name, 'needs a person in this shared project');
    throw error;
  }
  const permission =
    row.usage === 'owner' && row.owner.kind === 'person'
      ? 'execute'
      : row.owner.kind === 'project' && row.usage === 'everyone'
        ? 'execute'
        : row.owner.kind === 'project' && row.usage === 'code'
          ? 'code'
          : undefined;
  if (!permission || !(await store.hasProjectPermission(userId, projectId, permission)))
    throw builtinSecretUnavailable(binding.name, 'is unavailable to this person');
  return row;
}

/** Check each built-in entry of the exact snapshot before offering or accepting consent. */
export async function assertBuiltinSnapshotUsage(
  store: BuiltinSecretUsageStore,
  projectId: string,
  snapshot: BrokeredDopplerBinding,
  userId: string | null,
): Promise<void> {
  for (const binding of snapshot.bindings) {
    if ('storage' in binding) await authorizedBuiltinSecret(store, projectId, binding, userId);
  }
}

/** Recheck the approved version, rule and current project rights before a value is opened. */
export function createBuiltinSecretReader(
  store: BuiltinSecretUsageStore,
  personId: (person: DopplerPerson) => Promise<string | null>,
): BuiltinSecretReader {
  return async ({ projectId, secretId, name, version, person }) => {
    const row = await authorizedBuiltinSecret(
      store,
      projectId,
      { secretId, name, version },
      await personId(person),
    );
    const ownerKey = await store.safeSecrets.ownerKeyById(row.keyId);
    if (ownerKey === undefined) throw builtinSecretUnavailable(row.name, 'has no readable key');
    return {
      secret: {
        id: row.id,
        projectId: row.projectId,
        name: row.name,
        owner: row.owner,
        version: row.version,
        keyId: row.keyId,
        nonce: row.nonce,
        ciphertext: row.ciphertext,
      },
      ownerKey,
    };
  };
}

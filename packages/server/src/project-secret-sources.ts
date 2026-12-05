import type { EventStore, SafeSecretRow } from '@verity/store';

import type { DopplerPerson } from './doppler-credential.js';
import { personForCredential } from './personless-credential.js';
import { builtinSecretUnavailable, type BuiltinSecretReader } from './secret-access.js';
import {
  BUILTIN_SOURCE_PREFIX,
  type ProjectBuiltinSecret,
  type ProjectDopplerBinding,
} from './doppler-secret-reference.js';

/** Rules an agent can meet on the project's behalf. Any other rule, including one added
 *  later, keeps its secret from agents until it is handled here. */
const AGENT_USAGE_RULES: ReadonlySet<string> = new Set(['everyone', 'code']);

/**
 * Built-in secrets as sources an agent's reference resolves to (ADR 0035). Agents use a
 * secret on the project's behalf, so only project-owned secrets whose rule a member with
 * Code meets are usable; an "Only me" secret still claims its name, so `NAME` never
 * falls through to a Doppler secret of the same name.
 */
export function builtinSecretSources(
  rows: readonly Pick<SafeSecretRow, 'id' | 'name' | 'version' | 'owner' | 'usage'>[],
): ProjectBuiltinSecret[] {
  return rows.map((row) => ({
    storage: 'builtin',
    id: `${BUILTIN_SOURCE_PREFIX}${row.id}`,
    secretId: row.id,
    name: row.name,
    version: row.version,
    usable: row.owner.kind === 'project' && AGENT_USAGE_RULES.has(row.usage),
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

/**
 * Reads a built-in secret for one use. The approval named a version; a new value, a
 * deletion or a rule agents cannot meet ends it here, at the moment of use, and so does
 * a person who no longer has Code in the project. Work without a person acts for the
 * person `personForCredential` allows, exactly as a Doppler secret would (ADR 0023 §3).
 */
export function createBuiltinSecretReader(
  store: Pick<
    EventStore,
    'safeSecrets' | 'hasProjectPermission' | 'projectSandboxes' | 'projectTeam'
  >,
  personId: (person: DopplerPerson) => Promise<string | null>,
): BuiltinSecretReader {
  return async ({ projectId, secretId, name, version, person }) => {
    const row = await store.safeSecrets.get(projectId, secretId);
    if (row === undefined) throw builtinSecretUnavailable(name, 'was deleted after approval');
    if (row.version !== version)
      throw builtinSecretUnavailable(row.name, 'changed after approval; submit it again');
    if (row.owner.kind !== 'project' || !AGENT_USAGE_RULES.has(row.usage))
      throw builtinSecretUnavailable(row.name, 'is kept for a single person');
    // Every rule needs a person; work without one only where the project allows it.
    let userId: string;
    try {
      userId = await personForCredential(store, projectId, await personId(person));
    } catch {
      throw builtinSecretUnavailable(row.name, 'needs the person this work is done for');
    }
    if (row.usage === 'code' && !(await store.hasProjectPermission(userId, projectId, 'code')))
      throw builtinSecretUnavailable(row.name, 'needs a person who can work with code');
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

import { BROKERED_SECRET_REFERENCE } from '@verity/secret-contracts';

import { DopplerSecretResolutionError } from './doppler-secret-resolver.js';

/** One Doppler project and config a Verity project reads secrets from (ADR 0031). */
export interface ProjectDopplerBinding {
  readonly id: string;
  readonly connectionId: string;
  readonly tokenRevision?: string;
  readonly dopplerProject: string;
  readonly dopplerConfig: string;
  readonly isDefault: boolean;
}

/** Source ids of built-in secrets start with this; Doppler binding ids never do. */
export const BUILTIN_SOURCE_PREFIX = 'safe-secret:';

/**
 * A secret stored in Verity's Secret Safe (ADR 0035), as a source an agent's reference
 * can resolve to. `usable` is false for a secret whose usage rule agents cannot meet
 * yet: it still claims its name, so the reference never falls through to Doppler.
 */
export interface ProjectBuiltinSecret {
  readonly storage: 'builtin';
  /** `safe-secret:<secretId>`, the id approvals are bound to. */
  readonly id: string;
  readonly secretId: string;
  readonly name: string;
  readonly version: number;
  readonly usable: boolean;
  readonly ownerId?: string;
}

/** Where a project's secrets come from: its Doppler bindings and its built-in secrets. */
export type ProjectSecretSource = ProjectDopplerBinding | ProjectBuiltinSecret;

export function isBuiltinSource(source: ProjectSecretSource): source is ProjectBuiltinSecret {
  return 'storage' in source && source.storage === 'builtin';
}

export function dopplerBindingsOf(
  sources: readonly ProjectSecretSource[],
): ProjectDopplerBinding[] {
  return sources.filter((source): source is ProjectDopplerBinding => !isBuiltinSource(source));
}

/** A secret reference resolved to the binding or built-in secret that holds it. */
export type ResolvedSecretReference =
  | {
      readonly binding: ProjectDopplerBinding;
      readonly builtin?: undefined;
      /** The secret's name inside that binding's config. */
      readonly name: string;
    }
  | { readonly builtin: ProjectBuiltinSecret; readonly binding?: undefined; readonly name: string };

function bindingLabel(binding: Pick<ProjectDopplerBinding, 'dopplerProject' | 'dopplerConfig'>) {
  return `${binding.dopplerProject}/${binding.dopplerConfig}`;
}

/**
 * The message is relayed to the agent as is (phase `Doppler binding`), so it is
 * built only from a reference that matched {@link BROKERED_SECRET_REFERENCE} and
 * from Doppler slugs of the project's bindings — never from free text.
 */
function unresolvable(message: string): DopplerSecretResolutionError {
  return new DopplerSecretResolutionError(
    `${message} No secret value was exposed.`,
    'Doppler binding',
  );
}

/**
 * `NAME` names the project's built-in secret of that name and, only when there is
 * none, the default Doppler binding (ADR 0035). `project/config/NAME` always names
 * the binding of exactly that Doppler project and config. A binding that is gone —
 * removed from the project or with its connection deleted — is named in the error,
 * together with what is connected, so the agent can correct the reference.
 */
export function resolveSecretReference(
  sources: readonly ProjectSecretSource[],
  reference: string,
): ResolvedSecretReference {
  const bindings = dopplerBindingsOf(sources);
  const match = BROKERED_SECRET_REFERENCE.exec(reference);
  if (match === null) throw unresolvable('A secret reference is not valid.');
  const [, project, config, name] = match as unknown as [
    string,
    string | undefined,
    string | undefined,
    string,
  ];
  if (project === undefined || config === undefined) {
    const builtin = sources.find(
      (source): source is ProjectBuiltinSecret => isBuiltinSource(source) && source.name === name,
    );
    if (builtin !== undefined) {
      if (!builtin.usable) throw unresolvable(`Secret \`${name}\` is unavailable to the agent.`);
      return { builtin, name };
    }
    const binding = bindings.find((candidate) => candidate.isDefault);
    if (binding === undefined) throw unresolvable('This project has no Doppler binding.');
    return { binding, name };
  }
  const binding = bindings.find(
    (candidate) => candidate.dopplerProject === project && candidate.dopplerConfig === config,
  );
  if (binding === undefined) {
    const connected = bindings
      .map(bindingLabel)
      .filter((label) => BROKERED_SECRET_REFERENCE.test(`${label}/KEY`))
      .join(', ');
    throw unresolvable(
      `Doppler binding \`${project}/${config}\` is no longer connected to this project` +
        (connected === '' ? '.' : ` (connected: ${connected}).`),
    );
  }
  return { binding, name };
}

/** A built-in secret an approval is bound to: the secret and the version it approved. */
export interface ApprovedBuiltinSecret {
  readonly bindingId: string;
  readonly storage: 'builtin';
  readonly secretId: string;
  readonly name: string;
  readonly version: number;
}

/** The identity an approval is bound to: connection, project and config. */
export interface ApprovedDopplerBinding {
  readonly bindingId: string;
  readonly connectionId: string;
  readonly tokenRevision?: string;
  readonly includesBareReference?: boolean;
  readonly dopplerProject: string;
  readonly dopplerConfig: string;
}

/**
 * The bindings one request reads from, deduplicated and in a stable order. This is
 * what an approval is for: a change to any of them invalidates it, a change to
 * any other binding of the project does not.
 */
export function referencedBindings(
  sources: readonly ProjectSecretSource[],
  references: readonly string[],
): (ApprovedDopplerBinding | ApprovedBuiltinSecret)[] {
  const byKey = new Map<string, ApprovedDopplerBinding | ApprovedBuiltinSecret>();
  const resolved = references.map((reference) => ({
    reference,
    ...resolveSecretReference(sources, reference),
  }));
  for (const { reference, binding, builtin } of resolved) {
    if (builtin !== undefined) {
      byKey.set(`${BUILTIN_SOURCE_PREFIX}\0${builtin.secretId}`, {
        bindingId: builtin.id,
        storage: 'builtin',
        secretId: builtin.secretId,
        name: builtin.name,
        version: builtin.version,
      });
      continue;
    }
    const key = `${binding.connectionId}\0${binding.dopplerProject}\0${binding.dopplerConfig}`;
    const previous = byKey.get(key);
    const usesDefault =
      !reference.includes('/') ||
      (previous !== undefined && 'includesBareReference' in previous
        ? previous.includesBareReference
        : false);
    byKey.set(key, {
      bindingId: binding.id,
      connectionId: binding.connectionId,
      ...(binding.tokenRevision === undefined ? {} : { tokenRevision: binding.tokenRevision }),
      ...(usesDefault ? { includesBareReference: true } : {}),
      dopplerProject: binding.dopplerProject,
      dopplerConfig: binding.dopplerConfig,
    });
  }
  return [...byKey.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, binding]) => binding);
}

/**
 * The names the agent may use: built-in secrets first, then per binding, bare in the
 * default and in full elsewhere. A default-binding name a built-in secret shadows is
 * listed once, since the bare name resolves to the built-in one. Names are the input,
 * values never are.
 */
export function secretReferenceNames(
  entries: readonly { binding: ProjectDopplerBinding; names: readonly string[] }[],
  builtins: readonly ProjectBuiltinSecret[] = [],
  userId: string | null = null,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const builtin of builtins) {
    if (seen.has(builtin.name)) continue;
    // An unusable one still claims its name: the Doppler secret behind it never resolves.
    seen.add(builtin.name);
    if (builtin.usable && (builtin.ownerId === undefined || builtin.ownerId === userId))
      out.push(builtin.name);
  }
  for (const { binding, names } of [...entries].sort(
    (a, b) => Number(b.binding.isDefault) - Number(a.binding.isDefault),
  )) {
    for (const name of names) {
      const reference = binding.isDefault ? name : `${bindingLabel(binding)}/${name}`;
      if (seen.has(reference)) continue;
      seen.add(reference);
      out.push(reference);
    }
  }
  return out;
}

import {
  providerBindingRecordSchema,
  secretAliasRecordSchema,
  type ProviderBindingRecord,
  type ProviderBindingRef,
  type RunGrantClaims,
  type SecretAliasRecord,
  type SecretAliasRef,
} from '@verity/secret-contracts';

import {
  DOPPLER_API_ORIGIN,
  DOPPLER_DEFAULT_TIMEOUT_MS as DEFAULT_TIMEOUT_MS,
  DOPPLER_MAX_RESPONSE_BYTES as DEFAULT_MAX_RESPONSE_BYTES,
  DOPPLER_MAX_TIMEOUT_MS as MAX_ABORT_TIMEOUT_MS,
  DOPPLER_SECRET_NAME,
  DopplerSecretAbsentError,
  DopplerSecretResolutionError,
  dopplerResolutionRejected as rejected,
  downloadDopplerSecrets as downloadSecrets,
  readBoundedDopplerBody as readBoundedBody,
  type DopplerDownloadOptions,
} from '@verity/vault';

import type { HttpFetch } from './github.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });

import type { SecretResolver } from './secret-grant-broker.js';

export {
  DopplerSecretResolutionError,
  resolveDopplerProjectSecret,
  type DopplerSecretResolutionPhase,
} from '@verity/vault';

export interface DopplerSecretCatalog {
  resolveAlias(ref: SecretAliasRef, projectId: string): Promise<SecretAliasRecord | undefined>;
  resolveBinding(
    ref: ProviderBindingRef,
    projectId: string,
  ): Promise<ProviderBindingRecord | undefined>;
}

/** Return a fresh, owned credential buffer. The resolver consumes and zeroizes it after use. */
/** Reads the provider credential for a person in a project (ADR 0023 §3); `userId`
 *  null is a turn without a person. */
export type SecretCredentialReader = (
  credentialRef: string,
  context: { projectId: string; userId: string | null },
  scope: { dopplerProject: string; dopplerConfig: string },
) => Promise<Uint8Array | undefined>;

export interface DopplerSecretResolverOptions extends Omit<DopplerDownloadOptions, 'fetch'> {
  catalog: DopplerSecretCatalog;
  readCredential: SecretCredentialReader;
  fetch?: HttpFetch;
}
/** Lists names with the given person's connection; `userId` null as above. */
export type DopplerSecretNameLister = (
  binding: ProviderBindingRecord,
  userId: string | null,
) => Promise<string[]>;

function sameBinding(a: ProviderBindingRef, b: ProviderBindingRef): boolean {
  return a.id === b.id && a.version === b.version && a.provider === b.provider;
}

function sameProfile(alias: SecretAliasRecord, claims: RunGrantClaims): boolean {
  return (
    alias.profile.id === claims.profile.id &&
    alias.profile.version === claims.profile.version &&
    alias.profile.policyHash === claims.profile.policyHash
  );
}

/**
 * Resolve the exact aliases frozen into one grant from versioned server-owned catalog records and
 * Doppler. No credential or plaintext secret crosses this function except in its returned map,
 * which the broker immediately seals to the authenticated worker recipient.
 */
export function createDopplerSecretResolver(options: DopplerSecretResolverOptions): SecretResolver {
  if (options.apiOrigin !== undefined && options.apiOrigin !== DOPPLER_API_ORIGIN) {
    throw new Error('Doppler API origin must be https://api.doppler.com');
  }
  if (
    options.timeoutMs !== undefined &&
    (!Number.isSafeInteger(options.timeoutMs) ||
      options.timeoutMs <= 0 ||
      options.timeoutMs > MAX_ABORT_TIMEOUT_MS)
  ) {
    throw new Error(`Doppler timeout must be an integer from 1 to ${String(MAX_ABORT_TIMEOUT_MS)}`);
  }
  if (
    options.maxResponseBytes !== undefined &&
    (!Number.isSafeInteger(options.maxResponseBytes) || options.maxResponseBytes <= 0)
  ) {
    throw new Error('Doppler response limit must be a positive integer');
  }
  if (
    options.maxAttempts !== undefined &&
    (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts <= 0)
  ) {
    throw new Error('Doppler max attempts must be a positive integer');
  }
  if (
    options.retryDelayMs !== undefined &&
    (!Number.isSafeInteger(options.retryDelayMs) || options.retryDelayMs < 0)
  ) {
    throw new Error('Doppler retry delay must be a non-negative integer');
  }
  return async (claims) => {
    const resolved = new Map<string, Uint8Array>();
    try {
      const approvedBindings = new Map(
        claims.providerBindings.map((binding) => [
          `${binding.id}:${String(binding.version)}:${binding.provider}`,
          binding,
        ]),
      );
      const groups = new Map<
        string,
        {
          bindingRef: ProviderBindingRef;
          aliases: Array<{ record: SecretAliasRecord; target: string }>;
        }
      >();
      const targets = new Set<string>();

      for (const aliasRef of claims.aliases) {
        const alias = secretAliasRecordSchema.parse(
          await options.catalog.resolveAlias(aliasRef, claims.projectId),
        );
        if (
          alias.id !== aliasRef.id ||
          alias.version !== aliasRef.version ||
          alias.projectId !== claims.projectId ||
          alias.state !== 'active' ||
          !sameProfile(alias, claims) ||
          alias.injection.kind !== 'env'
        ) {
          throw rejected('secret alias');
        }
        const bindingKey = `${alias.binding.id}:${String(alias.binding.version)}:${alias.binding.provider}`;
        const approved = approvedBindings.get(bindingKey);
        if (approved === undefined || !sameBinding(alias.binding, approved))
          throw rejected('project configuration');
        if (!DOPPLER_SECRET_NAME.test(alias.providerKey)) throw rejected('secret alias');
        const target = alias.injection.target;
        if (targets.has(target)) throw rejected('secret alias');
        targets.add(target);
        const group = groups.get(bindingKey) ?? { bindingRef: approved, aliases: [] };
        group.aliases.push({ record: alias, target });
        groups.set(bindingKey, group);
      }

      for (const group of groups.values()) {
        const binding = providerBindingRecordSchema.parse(
          await options.catalog.resolveBinding(group.bindingRef, claims.projectId),
        );
        if (
          binding.id !== group.bindingRef.id ||
          binding.version !== group.bindingRef.version ||
          binding.provider !== 'doppler' ||
          binding.projectId !== claims.projectId ||
          binding.state !== 'active'
        ) {
          throw rejected('project configuration');
        }
        // A grant without a recorded person predates per-person connections; it
        // must not resolve through anyone's, least of all the instance token.
        if (claims.initiatorUserId === undefined) throw rejected('Doppler connection');
        const credential = await options.readCredential(
          binding.credentialRef,
          {
            projectId: claims.projectId,
            userId: claims.initiatorUserId,
          },
          { dopplerProject: binding.dopplerProject, dopplerConfig: binding.dopplerConfig },
        );
        if (credential === undefined) throw rejected('Doppler authentication', { binding });
        const keys = [...new Set(group.aliases.map(({ record }) => record.providerKey))];
        // The reader contract returns an owned buffer. downloadSecrets consumes and zeroizes it
        // after the Authorization header has been constructed.
        // A provider key the catalog derived from an alias is not the caller's to
        // learn, so an absent one collapses back into the opaque failure here.
        let values: Map<string, Uint8Array>;
        try {
          values = await downloadSecrets(binding, keys, credential, options);
        } catch (error) {
          // Provider keys came from the server-owned catalog and are not caller-visible.
          if (error instanceof DopplerSecretAbsentError) throw rejected('secret alias');
          throw error;
        }
        for (const { record, target } of group.aliases) {
          const value = values.get(record.providerKey);
          if (value === undefined) throw rejected('secret alias');
          resolved.set(target, value);
        }
      }
      Object.defineProperty(resolved, 'dispose', {
        value: () => {
          for (const value of new Set(resolved.values())) value.fill(0);
          resolved.clear();
        },
        enumerable: false,
      });
      return resolved;
    } catch (error) {
      for (const value of resolved.values()) value.fill(0);
      resolved.clear();
      if (error instanceof DopplerSecretResolutionError) throw error;
      throw rejected('project configuration');
    }
  };
}

/** List only Doppler key names. The names endpoint does not return secret values. */
export function createDopplerSecretNameLister(
  options: Pick<
    DopplerSecretResolverOptions,
    'readCredential' | 'fetch' | 'apiOrigin' | 'timeoutMs' | 'maxResponseBytes'
  >,
): DopplerSecretNameLister {
  if (options.apiOrigin !== undefined && options.apiOrigin !== DOPPLER_API_ORIGIN) {
    throw new Error('Doppler API origin must be https://api.doppler.com');
  }
  if (
    options.timeoutMs !== undefined &&
    (!Number.isSafeInteger(options.timeoutMs) ||
      options.timeoutMs <= 0 ||
      options.timeoutMs > MAX_ABORT_TIMEOUT_MS)
  ) {
    throw new Error(`Doppler timeout must be an integer from 1 to ${MAX_ABORT_TIMEOUT_MS}`);
  }
  if (
    options.maxResponseBytes !== undefined &&
    (!Number.isSafeInteger(options.maxResponseBytes) || options.maxResponseBytes <= 0)
  ) {
    throw new Error('Doppler response limit must be a positive integer');
  }
  return async (bindingInput, userId) => {
    const binding = providerBindingRecordSchema.parse(bindingInput);
    if (binding.provider !== 'doppler' || binding.state !== 'active') throw rejected();
    const credential = await options.readCredential(
      binding.credentialRef,
      {
        projectId: binding.projectId,
        userId,
      },
      { dopplerProject: binding.dopplerProject, dopplerConfig: binding.dopplerConfig },
    );
    if (credential === undefined) throw rejected();
    try {
      const token = utf8.decode(credential).trim();
      if (token.length === 0 || token.includes('\0')) throw rejected();
      return await fetchDopplerSecretNames(
        binding.dopplerProject,
        binding.dopplerConfig,
        token,
        options,
      );
    } catch {
      throw rejected();
    } finally {
      credential.fill(0);
    }
  };
}

/**
 * The name array out of a `/v3/configs/config/secrets/names` body.
 *
 * Doppler answers `{"names": [...]}`. Reading only `secrets` here meant every live
 * response parsed to `undefined`, so this lister rejected on every call — and the
 * one caller that matters, `brokeredSecretAliases` in `embedded.ts`, degrades a
 * rejection to `[]`. The alias names ADR 0011 D3 promises the agent were therefore
 * silently empty for every project, indistinguishable from a project that has no
 * secrets at all. The unit test missed it by mocking the shape the parser expected
 * instead of the one the provider sends.
 *
 * Deliberately strict: `names` is the only shape this endpoint returns, and the
 * sibling `/secrets` endpoint returns an object rather than an array, so tolerating
 * extra shapes would buy no compatibility and cost the ability to notice a call
 * pointed at the wrong endpoint. Anything else must reject loudly rather than
 * degrade to an empty list again.
 */
function namesArrayOf(parsed: unknown): unknown[] | undefined {
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const names = (parsed as { names?: unknown }).names;
  // `Array.isArray` widens an `unknown` to `any[]`, which the entry-typing rules
  // reject; narrow it explicitly so callers stay on `unknown[]`.
  return Array.isArray(names) ? (names as unknown[]) : undefined;
}

async function fetchDopplerSecretNames(
  dopplerProject: string,
  dopplerConfig: string,
  token: string,
  options: Pick<
    DopplerSecretResolverOptions,
    'fetch' | 'apiOrigin' | 'timeoutMs' | 'maxResponseBytes'
  >,
): Promise<string[]> {
  const url = new URL(`${options.apiOrigin ?? DOPPLER_API_ORIGIN}/v3/configs/config/secrets/names`);
  url.searchParams.set('project', dopplerProject);
  url.searchParams.set('config', dopplerConfig);
  url.searchParams.set('include_dynamic_secrets', 'false');
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const response = await doFetch(url.toString(), {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'verity',
    },
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  });
  if (!response.ok) throw rejected();
  const parsed = JSON.parse(
    await readBoundedBody(response, options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES),
  ) as unknown;
  const candidate = namesArrayOf(parsed);
  if (candidate === undefined || candidate.length > 10_000) throw rejected();
  const names = candidate.map((name) => {
    if (typeof name !== 'string' || !DOPPLER_SECRET_NAME.test(name)) throw rejected();
    return name;
  });
  return [...new Set(names)].sort();
}

/**
 * List key NAMES from an already project-scoped Doppler config token (the project-settings
 * `DOPPLER_TOKEN` path used by the live brokered HTTP tool). Names only, never values
 * (ADR 0011 D3).
 */
export async function listDopplerProjectSecretNames(options: {
  dopplerProject: string;
  dopplerConfig: string;
  token: Uint8Array;
  fetch?: HttpFetch;
}): Promise<string[]> {
  try {
    let token: string;
    try {
      token = utf8.decode(options.token).trim();
    } catch {
      throw rejected();
    }
    if (token.length === 0 || token.includes('\0')) throw rejected();
    try {
      return await fetchDopplerSecretNames(options.dopplerProject, options.dopplerConfig, token, {
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      });
    } catch {
      throw rejected();
    }
  } finally {
    options.token.fill(0);
  }
}

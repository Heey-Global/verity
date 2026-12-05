import type { BrokeredHttpProjectBinding } from './brokered-http-tool.js';
import {
  dopplerBindingsOf,
  isBuiltinSource,
  secretReferenceNames,
  type ProjectDopplerBinding,
} from './doppler-secret-reference.js';

/**
 * Secret NAMES (never values) for a turn's context, so the agent stops guessing
 * aliases (ADR 0011 D3). Built-in secrets are listed bare first (ADR 0035), names of
 * the default binding are listed bare, every other
 * binding's as `project/config/NAME` (ADR 0031). Resolved with the turn's person's
 * Doppler token for each binding's connection (ADR 0023 §3) and cached per person
 * and project: two people's tokens can see different names, and one person's list
 * must never answer for another. The cached names follow the current bindings.
 * A binding whose names cannot be listed is left out without failing the others.
 */
export function createBrokeredSecretAliases(options: {
  getProjectBindings(projectId: string): Promise<readonly BrokeredHttpProjectBinding[]>;
  credentialFor(
    userId: string | null,
    projectId: string,
    connectionId: string,
    scope: Pick<ProjectDopplerBinding, 'dopplerProject' | 'dopplerConfig'>,
  ): Promise<Uint8Array>;
  listNames(input: {
    dopplerProject: string;
    dopplerConfig: string;
    token: Uint8Array;
  }): Promise<string[]>;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const cache = new Map<
    string,
    { topology: string; names: readonly string[]; expiresAt: number }
  >();
  return async (
    projectId: string,
    initiatedBy: { readonly userId: string } | undefined,
  ): Promise<readonly string[]> => {
    const userId = initiatedBy?.userId ?? null;
    const cacheKey = `${userId ?? ''}\0${projectId}`;
    let sources: readonly BrokeredHttpProjectBinding[];
    try {
      sources = await options.getProjectBindings(projectId);
    } catch {
      return [];
    }
    const bindings = dopplerBindingsOf(sources);
    const builtins = sources.filter(isBuiltinSource);
    const topology = JSON.stringify([
      builtins.map((builtin) => [builtin.id, builtin.name, builtin.usable, builtin.ownerId]),
      ...bindings.map((binding) => [
        binding.id,
        binding.connectionId,
        binding.dopplerProject,
        binding.dopplerConfig,
        binding.isDefault,
        binding.tokenRevision,
      ]),
    ]);
    const cached = cache.get(cacheKey);
    if (cached?.topology === topology && cached.expiresAt > now()) return cached.names;
    cache.delete(cacheKey);
    if (bindings.length === 0) return secretReferenceNames([], builtins, userId);
    let ttlMs = 60_000;
    const loadNames = async (binding: (typeof bindings)[number]) => {
      let token: Uint8Array | undefined;
      try {
        token = await options.credentialFor(userId, projectId, binding.connectionId, binding);
        const names = await options.listNames({
          dopplerProject: binding.dopplerProject,
          dopplerConfig: binding.dopplerConfig,
          token,
        });
        return { binding, names };
      } catch {
        // Keep provider outages best-effort without paying the same network timeout
        // at the start of every turn. Retry soon enough to recover automatically.
        ttlMs = 10_000;
        return { binding, names: [] };
      } finally {
        token?.fill(0);
      }
    };
    const entries: Awaited<ReturnType<typeof loadNames>>[] = [];
    const deadline = AbortSignal.timeout(15_000);
    const timedOut = new Promise<false>((resolve) => {
      deadline.addEventListener('abort', () => resolve(false), { once: true });
    });
    let next = 0;
    const lookup = async () => {
      while (!deadline.aborted && next < bindings.length) {
        const index = next++;
        const result = await loadNames(bindings[index]!);
        if (!deadline.aborted) entries[index] = result;
      }
    };
    const workers = Promise.all(Array.from({ length: Math.min(4, bindings.length) }, lookup));
    if (!(await Promise.race([workers.then(() => true), timedOut]))) ttlMs = 10_000;
    const names = secretReferenceNames(entries.flat(), builtins, userId);
    if (cache.size >= 256) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(cacheKey, { topology, names, expiresAt: now() + ttlMs });
    return names;
  };
}

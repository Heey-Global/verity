import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { canonicalEgressTarget } from '@verity/store';

/** A complete answer established that the name has no public unicast address. */
export const EGRESS_DNS_NOT_PUBLIC = 'EGRESS_DNS_NOT_PUBLIC';
/** A complete answer mixed public and non-public addresses; `publicAddresses` lists the former. */
export const EGRESS_DNS_MIXED = 'EGRESS_DNS_MIXED';
const forbidden = (code: string, publicAddresses: readonly string[] = []): Error =>
  Object.assign(new Error('Forbidden project DNS answer'), { code, publicAddresses });

export interface ProjectEgressResolution {
  addresses: readonly string[];
  expiresAt: number;
}
interface DnsRecord {
  address: string;
  ttl: number;
}
interface ProjectResolver {
  resolve4(host: string, options: { ttl: true }): Promise<DnsRecord[]>;
  resolve6(host: string, options: { ttl: true }): Promise<DnsRecord[]>;
  cancel(): void;
}

/** Host-owned DNS only. Call after route classification and grant validation;
 * this function does not authorize a hostname or expose DNS to the sandbox.
 */
export function createProjectEgressResolver(options: {
  servers: readonly string[];
  destinationAllowed(address: string): Promise<boolean>;
  now?: () => number;
  createResolver?: () => ProjectResolver;
}): (host: string) => Promise<ProjectEgressResolution> {
  if (
    !options.servers.length ||
    options.servers.length > 3 ||
    options.servers.some((server) => !isIP(server))
  )
    throw new Error('Explicit DNS server addresses are required');
  const servers = [...options.servers];
  const now = options.now ?? Date.now;
  const create =
    options.createResolver ??
    (() => {
      const resolver = new Resolver({ timeout: 500, tries: 1 });
      resolver.setServers(servers);
      return resolver;
    });
  return async (host) => {
    const target = canonicalEgressTarget({ host, protocol: 'tcp', port: 443 });
    if (isIP(target.host) || target.host !== host)
      throw new Error('Expected a canonical granted hostname');
    const resolver = create();
    const startedAt = now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const results = await Promise.race([
        Promise.all(
          [resolver.resolve4(host, { ttl: true }), resolver.resolve6(host, { ttl: true })].map(
            async (pending) =>
              pending.catch((error: unknown) => {
                // Absence of one family is normal; resolver failures are not absence.
                if ((error as NodeJS.ErrnoException).code === 'ENODATA') return [];
                throw error;
              }),
          ),
        ),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Project DNS deadline exceeded')), 1000);
        }),
      ]);
      const records = results.flat();
      if (!records.length)
        throw Object.assign(new Error('Invalid project DNS answer count'), {
          code: EGRESS_DNS_NOT_PUBLIC,
        });
      if (records.length > 32) throw new Error('Invalid project DNS answer count');
      // Structure first, for every record, so the outcome never depends on record order.
      for (const [family, answers] of results.entries())
        for (const record of answers)
          if (
            isIP(record.address) !== (family === 0 ? 4 : 6) ||
            !Number.isSafeInteger(record.ttl) ||
            record.ttl <= 0
          )
            throw new Error('Forbidden project DNS answer');
      // Sinkholed, private and host/project addresses are definitive, not outages.
      const publicAddresses: string[] = [];
      for (const record of records)
        if (
          ipaddr.parse(record.address).range() === 'unicast' &&
          (await options.destinationAllowed(record.address))
        )
          publicAddresses.push(ipaddr.parse(record.address).toString());
      if (publicAddresses.length !== records.length)
        throw forbidden(publicAddresses.length ? EGRESS_DNS_MIXED : EGRESS_DNS_NOT_PUBLIC, [
          ...new Set(publicAddresses),
        ]);
      const expiresAt = startedAt + Math.min(...records.map((record) => record.ttl), 86400) * 1000;
      if (now() >= expiresAt) throw new Error('Project DNS answer expired');
      return {
        addresses: [...new Set(records.map((record) => ipaddr.parse(record.address).toString()))],
        expiresAt,
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      resolver.cancel();
    }
  };
}

/** Keep protected inventory DNS independent from per-admission host/Docker checks. */
export function createProjectEgressResolvers(
  options: Parameters<typeof createProjectEgressResolver>[0],
): {
  resolve: ReturnType<typeof createProjectEgressResolver>;
  resolveProtected: ReturnType<typeof createProjectEgressResolver>;
} {
  const resolve = createProjectEgressResolver(options);
  return {
    resolve,
    // Inventory protects every public broker/system front end, including public
    // host-owned addresses. Admission separately excludes host/project networks.
    resolveProtected: createProjectEgressResolver({
      ...options,
      destinationAllowed: () => Promise.resolve(true),
    }),
  };
}

/** The first answer for a newly approved name is still on its way. */
export const EGRESS_DNS_PENDING = 'EGRESS_DNS_PENDING';
const definitive = new Set([
  'ENOTFOUND',
  'ENODATA',
  EGRESS_DNS_NOT_PUBLIC,
  EGRESS_DNS_MIXED,
] as readonly unknown[]);

/** Separates admission, which renews a one-second lease four times a second, from DNS.
 *
 * An upstream cache counts a TTL down to zero and sometimes answers slowly. Neither says
 * that an approved name lost its address, so an answer stays usable for at least
 * `minFreshMs`, and for `staleMs` more while only transient failures follow it. A complete
 * answer without public addresses, or a mixed one, ends the earlier answer at once. The
 * caller still checks every returned address against host and project networks each time.
 */
export function createEgressResolutionCache(options: {
  resolve(host: string): Promise<ProjectEgressResolution>;
  now?: () => number;
  /** Ages entries, so a wall-clock step cannot extend one. */
  monotonic?: () => number;
  /** How long one admission waits for a first answer. */
  waitMs?: number;
  minFreshMs?: number;
  staleMs?: number;
}): (host: string) => Promise<ProjectEgressResolution> {
  const now = options.now ?? Date.now;
  const monotonic = options.monotonic ?? (() => performance.now());
  const { waitMs = 100, minFreshMs = 30_000, staleMs = 60_000 } = options;
  interface Entry {
    answer?: { addresses: readonly string[]; freshUntil: number; staleUntil: number };
    failure?: { error: unknown; retryAt: number };
    pending?: Promise<void>;
  }
  const entries = new Map<string, Entry>();
  // An answer about to run out would shorten the whole project's packet lease with it.
  const usable = (entry: Entry) =>
    entry.answer && entry.answer.staleUntil - monotonic() > 2_000 ? entry.answer : undefined;
  const start = (host: string, entry: Entry) => {
    const startedAt = monotonic();
    entry.pending = options
      .resolve(host)
      .then(
        ({ addresses, expiresAt }) => {
          const freshUntil = Math.max(monotonic() + (expiresAt - now()), startedAt + minFreshMs);
          entry.answer = { addresses, freshUntil, staleUntil: freshUntil + staleMs };
          delete entry.failure;
        },
        (error: unknown) => {
          const final = definitive.has((error as NodeJS.ErrnoException | undefined)?.code);
          if (final) delete entry.answer;
          entry.failure = { error, retryAt: monotonic() + (final ? 5_000 : 1_000) };
        },
      )
      .finally(() => {
        delete entry.pending;
      });
    return entry.pending;
  };
  return async (host) => {
    let entry = entries.get(host);
    if (!entry) {
      // Names nobody asks for any more: their answer or last failure has run out.
      for (const [name, old] of entries)
        if (!old.pending && !usable(old) && (old.failure?.retryAt ?? 0) <= monotonic())
          entries.delete(name);
      entries.set(host, (entry = {}));
    }
    const due =
      (entry.answer?.freshUntil ?? 0) <= monotonic() &&
      (entry.failure?.retryAt ?? 0) <= monotonic();
    if (due && !entry.pending) void start(host, entry);
    // Only a name without any outcome is worth a wait. A repeated lookup of a failing name
    // keeps its reason and never holds up the renewals of other projects.
    if (!usable(entry) && !entry.failure && entry.pending) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        entry.pending,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, waitMs);
        }),
      ]);
      clearTimeout(timer);
    }
    const answer = usable(entry);
    if (answer)
      return {
        addresses: answer.addresses,
        expiresAt: Math.floor(now() + (answer.staleUntil - monotonic())),
      };
    if (entry.failure) throw entry.failure.error;
    throw Object.assign(new Error('Project DNS answer pending'), { code: EGRESS_DNS_PENDING });
  };
}

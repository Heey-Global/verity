import { constants } from 'node:fs';
import { ProjectEgressHealthError, ProjectEgressHostRefusal } from './project-egress-health.js';
import { open, lstat, realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isIP } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ipaddr from 'ipaddr.js';
import { z } from 'zod';
import { canonicalEgressTarget, type ProjectEgressStore } from '@verity/store';
import { projectEgressHostDocker } from './project-egress-host-runtime.js';
import {
  mandatoryEgressRoute,
  type ProtectedAddressInventory,
} from './project-egress-classification.js';

/** Fixed installation files only. No path comes from the control protocol. */
export async function readEgressHostConfiguration(path: string): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    },
  );
  if (!file) return undefined;
  try {
    const value = await file.stat();
    if (
      !value.isFile() ||
      value.uid !== 0 ||
      (value.mode & 0o077) !== 0 ||
      value.size > 65536 ||
      (await realpath(path)) !== path
    )
      throw new Error('Untrusted host configuration');
    for (let parent = dirname(path); ; parent = dirname(parent)) {
      const stat = await lstat(parent);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        stat.uid !== 0 ||
        (stat.mode & 0o022) !== 0
      )
        throw new Error('Untrusted host configuration directory');
      if (parent === '/') break;
    }
    return JSON.parse(await file.readFile('utf8')) as unknown;
  } finally {
    await file.close();
  }
}
const canonicalHosts = (limit: number) =>
  z
    .array(z.string())
    .max(limit)
    .transform((hosts) =>
      hosts.map((host) => canonicalEgressTarget({ host, protocol: 'tcp', port: 443 }).host),
    );
export const egressHostAuthority = z.strictObject({
  /** False until the managed deployment supplies every configured broker/system host. */
  managedInventoryComplete: z.boolean().optional(),
  databaseUrl: z
    .string()
    .url()
    .refine((value) => ['postgres:', 'postgresql:'].includes(new URL(value).protocol)),
  dnsServers: z
    .array(z.union([z.ipv4(), z.ipv6()]))
    .min(1)
    .max(3),
  /** Deployment-specific broker/system host names (Matrix, OpenCode, private MCP). */
  mandatoryHosts: canonicalHosts(100)
    .refine((hosts) => hosts.every((host) => isIP(host) === 0), {
      message: 'Broker and system hosts must be names, not addresses',
    })
    .default([]),
});

interface EgressHostAddressSources {
  addresses(): Promise<string>;
  docker(...args: string[]): Promise<string>;
}
const hostAddressSources: EgressHostAddressSources = {
  addresses: async () =>
    (
      await promisify(execFile)('/sbin/ip', ['-j', 'address', 'show'], {
        timeout: 1000,
        maxBuffer: 2 * 1024 * 1024,
      })
    ).stdout,
  docker: projectEgressHostDocker,
};

/** One complete reading of the host's own addresses and every Docker subnet. */
async function readHostExclusions(
  io: EgressHostAddressSources,
): Promise<(address: string) => boolean> {
  const interfaces = z
    .array(z.object({ addr_info: z.array(z.object({ local: z.string() })) }))
    .parse(JSON.parse(await io.addresses()));
  const local = new Set(
    interfaces.flatMap((item) => item.addr_info.map((info) => ipaddr.parse(info.local).toString())),
  );
  const ids = (await io.docker('network', 'ls', '-q', '--no-trunc'))
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  if (!ids.length || ids.length > 10000 || ids.some((id) => !/^[a-f0-9]{64}$/u.test(id)))
    throw new Error('Invalid host network inventory');
  const ranges: ReturnType<typeof ipaddr.parseCIDR>[] = [];
  // Bound daemon argument and response sizes independently of project count.
  for (let offset = 0; offset < ids.length; offset += 64) {
    const networks = z
      .array(
        z.object({
          IPAM: z.object({
            Config: z.array(z.object({ Subnet: z.string().optional() })).nullable(),
          }),
        }),
      )
      .parse(JSON.parse(await io.docker('network', 'inspect', ...ids.slice(offset, offset + 64))));
    if (networks.length !== Math.min(64, ids.length - offset))
      throw new Error('Incomplete host network inventory');
    for (const network of networks)
      for (const subnet of network.IPAM.Config ?? [])
        if (subnet.Subnet) ranges.push(ipaddr.parseCIDR(subnet.Subnet));
  }
  return (address) => {
    const candidate = ipaddr.parse(address);
    if (local.has(candidate.toString())) return true;
    return ranges.some((range) =>
      candidate instanceof ipaddr.IPv4
        ? range[0] instanceof ipaddr.IPv4 && candidate.match(range[0], range[1])
        : range[0] instanceof ipaddr.IPv6 && candidate.match(range[0], range[1]),
    );
  };
}

/** Re-reads all host addresses and every Docker subnet on each call. Public project
 * CIDRs and publicly addressed host control sockets are protected too.
 */
export async function egressHostDestinationAllowed(
  address: string,
  io: EgressHostAddressSources = hostAddressSources,
): Promise<boolean> {
  if (ipaddr.parse(address).range() !== 'unicast') return false;
  return !(await readHostExclusions(io))(address);
}

/** How long a finished reading may answer for further addresses. Counted from its end:
 * on a slow host it would otherwise be outdated before the next address asks. */
const HOST_EXCLUSIONS_MS = 250;
/** The oldest state any answer may rest on, no longer than a packet lease. */
const HOST_EXCLUSIONS_TOTAL_MS = 1000;
/** The same check for many addresses of one refresh. A reading per address would spend
 * the one-second packet lease on subprocesses, so a few more grants close all of them.
 * A failed reading is never reused.
 */
export function createEgressHostDestinationCheck(
  io: EgressHostAddressSources = hostAddressSources,
  monotonic: () => number = () => performance.now(),
): (address: string) => Promise<boolean> {
  let reading:
    | { startedAt: number; endedAt?: number; excluded: Promise<(address: string) => boolean> }
    | undefined;
  return async (address) => {
    if (ipaddr.parse(address).range() !== 'unicast') return false;
    const time = monotonic();
    if (
      !reading ||
      time - reading.startedAt >= HOST_EXCLUSIONS_TOTAL_MS ||
      (reading.endedAt !== undefined && time - reading.endedAt >= HOST_EXCLUSIONS_MS)
    ) {
      const next: NonNullable<typeof reading> = {
        startedAt: time,
        excluded: readHostExclusions(io),
      };
      reading = next;
      next.excluded.then(
        () => {
          next.endedAt = monotonic();
        },
        () => {
          if (reading === next) reading = undefined;
        },
      );
    }
    return !(await reading.excluded)(address);
  };
}

/** Absence is a closed direct path, not a legacy-network fallback. */
export const unavailableEgressAuthority: Pick<ProjectEgressStore, 'readForAdmission'> = {
  readForAdmission: () => Promise.reject(new Error('Host admission authority is not configured')),
};

/** Direct admission checks: any public name that is not broker-only, at an address
 * that is neither a host/project destination nor a protected front end. Which names a
 * project reaches is its own grants; there is no host-side inventory.
 */
export function egressHostDirectChecks(
  authority: z.infer<typeof egressHostAuthority> | undefined,
  protectedAddresses: Pick<ProtectedAddressInventory, 'allows'>,
  destinationAllowed: (address: string) => Promise<boolean> = egressHostDestinationAllowed,
): {
  directTargetAllowed(host: string): Promise<boolean>;
  destinationAllowed(address: string): Promise<boolean>;
} {
  return {
    directTargetAllowed: (host) =>
      Promise.resolve(
        authority !== undefined &&
          authority.managedInventoryComplete !== false &&
          mandatoryEgressRoute(host, authority.mandatoryHosts) === undefined,
      ),
    destinationAllowed: async (address) =>
      protectedAddresses.allows(address) && (await destinationAllowed(address)),
  };
}

/** Installed packet filtering alone does not establish usable managed protection. */
export function verifyEgressHostAuthorityReady(
  authority: z.infer<typeof egressHostAuthority> | undefined,
): void {
  if (authority === undefined)
    throw new ProjectEgressHostRefusal('relay_only', 'Direct authority is not configured');
  if (authority.managedInventoryComplete === false)
    throw new ProjectEgressHealthError('mandatory_inventory_incomplete');
}

/** Complete host-owned exclusion snapshot for the temporary public build policy.
 * Even globally addressed connected LANs and Docker networks are not Internet.
 */
export async function egressBuildProtectedNetworks(
  io = {
    addresses: async () =>
      (
        await promisify(execFile)('/sbin/ip', ['-j', 'address', 'show'], {
          timeout: 1000,
          maxBuffer: 2 * 1024 * 1024,
        })
      ).stdout,
    docker: projectEgressHostDocker,
    routes: async () =>
      JSON.stringify(
        (
          await Promise.all(
            ['-4', '-6'].map(async (family) => {
              const result = await promisify(execFile)(
                '/sbin/ip',
                ['-j', family, 'route', 'show', 'table', 'all'],
                { timeout: 1000, maxBuffer: 2 * 1024 * 1024 },
              );
              return z.array(z.unknown()).parse(JSON.parse(result.stdout));
            }),
          )
        ).flat(),
      ),
  },
): Promise<{ blocked: string[]; uplinks: string[] }> {
  const interfaces = z
    .array(
      z.object({
        addr_info: z.array(
          z.object({ local: z.string(), prefixlen: z.number().int().nonnegative() }),
        ),
      }),
    )
    .parse(JSON.parse(await io.addresses()));
  const result: string[] = [];
  const add = (value: string) => {
    if (result.length >= 30000) throw new Error('Build network inventory too large');
    const parsed = ipaddr.parseCIDR(value);
    result.push(`${parsed[0].toString()}/${parsed[1]}`);
  };
  for (const item of interfaces)
    for (const address of item.addr_info) add(`${address.local}/${address.prefixlen}`);
  const ids = (await io.docker('network', 'ls', '-q', '--no-trunc'))
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  if (!ids.length || ids.length > 10000 || ids.some((id) => !/^[a-f0-9]{64}$/u.test(id)))
    throw new Error('Invalid build network inventory');
  for (let offset = 0; offset < ids.length; offset += 64) {
    const batch = ids.slice(offset, offset + 64);
    const networks = z
      .array(
        z.object({
          Id: z.string(),
          IPAM: z.object({
            Config: z.array(z.object({ Subnet: z.string().optional() })).nullable(),
          }),
        }),
      )
      .parse(JSON.parse(await io.docker('network', 'inspect', ...batch)));
    if (
      networks.length !== batch.length ||
      networks.some((network, index) => network.Id !== batch[index])
    )
      throw new Error('Incomplete build network inventory');
    for (const network of networks)
      for (const subnet of network.IPAM.Config ?? []) if (subnet.Subnet) add(subnet.Subnet);
  }
  const routes = z
    .array(
      z.object({
        dst: z.string().optional(),
        dev: z.string().optional(),
        type: z.string().optional(),
      }),
    )
    .parse(JSON.parse(await io.routes()));
  const uplinks = [
    ...new Set(
      routes
        .filter((route) => route.dst === 'default' && (!route.type || route.type === 'unicast'))
        .map((route) =>
          z
            .string()
            .regex(/^[a-zA-Z0-9_.:-]{1,15}$/u)
            .parse(route.dev),
        ),
    ),
  ];
  if (!uplinks.length || uplinks.some((dev) => !dev || !/^[a-zA-Z0-9_.:-]{1,15}$/u.test(dev)))
    throw new Error('Missing build Internet route');
  return { blocked: [...new Set(result)], uplinks };
}

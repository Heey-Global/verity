import { isIP } from 'node:net';

/** The guard's own nftables table. It never reads or changes any other table. */
export const LOCAL_NETWORK_TABLE = 'verity_local_network';

/**
 * Destinations that are not the public internet: private, carrier-grade NAT (which VPNs
 * such as Tailscale use), link-local with the cloud metadata address, and reserved ranges.
 */
const LOCAL_IPV4 = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '224.0.0.0/3',
];
const LOCAL_IPV6 = ['::/127', '64:ff9b:1::/48', 'fc00::/7', 'fe80::/10', 'fec0::/10', 'ff00::/8'];

/** How long a refused attempt stays readable for the Server. */
const REFUSED_SECONDS = 60;
const MAX_NETWORKS = 1000;
const MAX_ALLOWED = 20_000;

export interface LocalNetworkAllowance {
  bridge: string;
  address: string;
  protocol: 'tcp' | 'udp';
  port: number;
  /** Unix milliseconds; null stays until the next state leaves it out. */
  expiresAt: number | null;
}

/** Everything the guard enforces. A state replaces the previous one as a whole. */
export interface LocalNetworkState {
  /** Bridges of project sandboxes: refused attempts are reported. */
  sandboxes: string[];
  /** Bridges of image build steps: no allowances and no reports. */
  builds: string[];
  /** Name servers build steps query directly; the guard reads them from its host. */
  buildResolvers: string[];
  /** Name servers sandboxes may query: the configured ones, Docker's and the host's. */
  sandboxResolvers: string[];
  allowed: LocalNetworkAllowance[];
}

export interface LocalNetworkAttempt {
  bridge: string;
  address: string;
  protocol: 'tcp' | 'udp';
  port: number;
}

const isBridge = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}$/u.test(value);
const isAddress = (value: unknown): value is string =>
  typeof value === 'string' && !value.includes('%') && isIP(value) !== 0;
const isPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = <T>(value: unknown, item: (entry: unknown) => entry is T, max: number): T[] => {
  if (!Array.isArray(value) || value.length > max || !value.every(item))
    throw new Error('Invalid local network state');
  return value;
};

const isAllowance = (value: unknown): value is LocalNetworkAllowance =>
  isRecord(value) &&
  isBridge(value.bridge) &&
  isAddress(value.address) &&
  (value.protocol === 'tcp' || value.protocol === 'udp') &&
  isPort(value.port) &&
  (value.expiresAt === null || Number.isSafeInteger(value.expiresAt));

/** Name servers outside the host itself; the loopback stub is not reachable from a build. */
export function nameServers(resolvConf: string): string[] {
  return resolvConf
    .split('\n')
    .map((line) => /^\s*nameserver\s+(\S+)/u.exec(line)?.[1])
    .filter(isAddress)
    .filter((address) => !address.startsWith('127.') && address !== '::1')
    .slice(0, 16);
}

/** The `dns` setting of Docker's daemon.json. Docker queries these servers from the container's
 * own network, unlike the ones it takes from the host. */
export function daemonNameServers(daemonJson: string): string[] {
  const parsed: unknown = JSON.parse(daemonJson);
  const servers = isRecord(parsed) && Array.isArray(parsed.dns) ? (parsed.dns as unknown[]) : [];
  return servers.filter(isAddress).slice(0, 16);
}

/** Every value ends up in an nft script, so nothing unchecked may pass. */
export function parseLocalNetworkState(value: unknown): LocalNetworkState {
  if (!isRecord(value)) throw new Error('Invalid local network state');
  return {
    sandboxes: listOf(value.sandboxes, isBridge, MAX_NETWORKS),
    builds: listOf(value.builds, isBridge, MAX_NETWORKS),
    buildResolvers: listOf(value.buildResolvers ?? [], isAddress, 16),
    sandboxResolvers: listOf(value.sandboxResolvers ?? [], isAddress, 48),
    allowed: listOf(value.allowed, isAllowance, MAX_ALLOWED),
  };
}

const elements = (values: readonly string[]): string =>
  values.length === 0 ? '' : ` elements = { ${[...new Set(values)].join(', ')} };`;

/**
 * One atomic nft transaction that replaces the guard's table.
 *
 * There is no exception for established connections: a sandbox's own traffic is checked on
 * every packet, so removing an allowance also ends connections that used it. Only replies to
 * a connection someone else opened to the sandbox pass, which previews on published ports need.
 *
 * Allowances match the destination the sandbox dialled (`ct original`). Docker rewrites the
 * destination of a published port before this hook, and an approval names what was dialled.
 */
export function localNetworkRules(state: LocalNetworkState, now: number): string {
  const guarded = [...state.sandboxes, ...state.builds];
  const allowed = (version: 4 | 6): string[] => {
    // One entry per target: nft refuses a transaction that lists an element twice.
    const longest = new Map<string, number | null>();
    for (const entry of state.allowed) {
      if (isIP(entry.address) !== version || !state.sandboxes.includes(entry.bridge)) continue;
      if (entry.expiresAt !== null && entry.expiresAt <= now) continue;
      const key = `"${entry.bridge}" . ${entry.address} . ${entry.protocol} . ${String(entry.port)}`;
      const known = longest.get(key);
      longest.set(
        key,
        known === null || entry.expiresAt === null ? null : Math.max(known ?? 0, entry.expiresAt),
      );
    }
    return Array.from(longest, ([key, expiresAt]) =>
      expiresAt === null
        ? key
        : `${key} timeout ${String(Math.max(1, Math.ceil((expiresAt - now) / 1000)))}s`,
    );
  };
  const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`);
  const resolvers = (version: 4 | 6) =>
    [
      ...state.builds.flatMap((bridge) =>
        state.buildResolvers.map((address) => ({ bridge, address })),
      ),
      ...state.sandboxes.flatMap((bridge) =>
        state.sandboxResolvers.map((address) => ({ bridge, address })),
      ),
    ]
      .filter(({ address }) => isIP(address) === version)
      .map(({ bridge, address }) => `"${bridge}" . ${address}`);
  const attempt = 'type ifname . ipv4_addr . inet_proto . inet_service;';
  const attempt6 = 'type ifname . ipv6_addr . inet_proto . inet_service;';
  const refused = `flags dynamic,timeout; timeout ${String(REFUSED_SECONDS)}s; size 4096;`;
  return `table inet ${LOCAL_NETWORK_TABLE}
delete table inet ${LOCAL_NETWORK_TABLE}
table inet ${LOCAL_NETWORK_TABLE} {
  set guarded { type ifname;${elements(quoted(guarded))} }
  set sandboxes { type ifname;${elements(quoted(state.sandboxes))} }
  set same_bridge { type ifname . ifname;${elements(guarded.map((name) => `"${name}" . "${name}"`))} }
  set local4 { type ipv4_addr; flags interval;${elements(LOCAL_IPV4)} }
  set local6 { type ipv6_addr; flags interval;${elements(LOCAL_IPV6)} }
  set resolvers4 { type ifname . ipv4_addr;${elements(resolvers(4))} }
  set resolvers6 { type ifname . ipv6_addr;${elements(resolvers(6))} }
  set allowed4 { ${attempt} flags timeout;${elements(allowed(4))} }
  set allowed6 { ${attempt6} flags timeout;${elements(allowed(6))} }
  set refused4 { ${attempt} ${refused} }
  set refused6 { ${attempt6} ${refused} }
  chain refuse {
    iifname @sandboxes meta nfproto ipv4 meta l4proto { tcp, udp } update @refused4 { iifname . ct original ip daddr . meta l4proto . ct original proto-dst }
    iifname @sandboxes meta nfproto ipv6 meta l4proto { tcp, udp } update @refused6 { iifname . ct original ip6 daddr . meta l4proto . ct original proto-dst }
    meta l4proto tcp reject with tcp reset
    reject with icmpx type admin-prohibited
  }
  chain permitted {
    ct direction reply accept
    icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert, nd-router-solicit } accept
    meta nfproto ipv4 meta l4proto { tcp, udp } iifname . ct original ip daddr . meta l4proto . ct original proto-dst @allowed4 accept
    meta nfproto ipv6 meta l4proto { tcp, udp } iifname . ct original ip6 daddr . meta l4proto . ct original proto-dst @allowed6 accept
    meta nfproto ipv4 meta l4proto { tcp, udp } th dport 53 iifname . ip daddr @resolvers4 accept
    meta nfproto ipv6 meta l4proto { tcp, udp } th dport 53 iifname . ip6 daddr @resolvers6 accept
  }
  chain from_sandbox {
    iifname . oifname @same_bridge accept
    jump permitted
    ip daddr @local4 goto refuse
    ip6 daddr @local6 goto refuse
  }
  chain to_host {
    jump permitted
    goto refuse
  }
  chain forward {
    type filter hook forward priority -150; policy accept;
    iifname @guarded goto from_sandbox
  }
  chain input {
    type filter hook input priority -150; policy accept;
    iifname @guarded goto to_host
  }
}
`;
}

/** nft names protocols from /etc/protocols, which a slim image lacks; it then prints numbers. */
const PROTOCOLS = new Map<unknown, 'tcp' | 'udp'>([
  ['tcp', 'tcp'],
  ['udp', 'udp'],
  [6, 'tcp'],
  [17, 'udp'],
]);

/** Read `nft -j list set` output. Unknown shapes are skipped: a report is never authority. */
export function parseRefusedAttempts(output: unknown): LocalNetworkAttempt[] {
  if (!isRecord(output) || !Array.isArray(output.nftables)) return [];
  const attempts: LocalNetworkAttempt[] = [];
  for (const entry of output.nftables as unknown[]) {
    const set = isRecord(entry) && isRecord(entry.set) ? entry.set : undefined;
    if (!Array.isArray(set?.elem)) continue;
    for (const item of set.elem as unknown[]) {
      const wrapped = isRecord(item) && isRecord(item.elem) ? item.elem.val : item;
      const parts = isRecord(wrapped) ? wrapped.concat : undefined;
      if (!Array.isArray(parts)) continue;
      const [bridge, address, listed, port] = parts as unknown[];
      const protocol = PROTOCOLS.get(listed);
      if (isBridge(bridge) && isAddress(address) && protocol !== undefined && isPort(port))
        attempts.push({ bridge, address, protocol, port });
    }
  }
  return attempts;
}

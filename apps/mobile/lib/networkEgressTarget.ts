/** Names people know a port by; everything else shows its number alone. */
const SERVICES: Partial<Record<number, string>> = {
  22: 'SSH',
  53: 'DNS',
  80: 'HTTP',
  443: 'HTTPS',
  445: 'SMB',
  2049: 'NFS',
  3306: 'MySQL',
  5432: 'PostgreSQL',
  6379: 'Redis',
};

export function portLabel(target: { protocol: 'tcp' | 'udp'; port: number }): string {
  const service = target.protocol === 'tcp' ? SERVICES[target.port] : undefined;
  return `Port ${target.port}${service ? ` (${service})` : ''} · ${target.protocol.toUpperCase()}`;
}

/**
 * How a destination on the operator's own network is described, or undefined for the
 * internet. Only addresses are recognized: the Server decides what may be allowed, this
 * only labels it. 100.64.0.0/10 is the range VPNs such as Tailscale give to devices.
 */
export function localNetworkLabel(host: string): string | undefined {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/u.exec(host);
  if (v4) {
    if (host.split('.').some((part) => Number(part) > 255)) return undefined;
    const [first, second] = [Number(v4[1]), Number(v4[2])];
    if (first === 100 && second >= 64 && second <= 127) return 'Local network (VPN)';
    if (
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168)
    )
      return 'Local network';
    return undefined;
  }
  return host.includes(':') && /^f[cd]/iu.test(host) ? 'Local network' : undefined;
}

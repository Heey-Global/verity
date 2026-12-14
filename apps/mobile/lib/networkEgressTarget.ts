export function portLabel(target: { protocol: 'tcp' | 'udp'; port: number }): string {
  const services: Partial<Record<number, string>> = { 22: 'SSH', 80: 'HTTP', 443: 'HTTPS' };
  const service = target.protocol === 'tcp' ? services[target.port] : undefined;
  return `Port ${target.port}${service ? ` (${service})` : ''} · ${target.protocol.toUpperCase()}`;
}

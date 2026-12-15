import { Row, Text } from '../../components/ui';

export const ignore = () => undefined;
export const project = 'Shop App';
export const site = 'registry.npmjs.org';

const PORT_NAMES: Record<number, string> = {
  22: 'SSH',
  80: 'HTTP',
  443: 'HTTPS',
  5432: 'PostgreSQL',
};
/** Always the number, the common name in brackets when there is one. */
export const port = (n: number) => (PORT_NAMES[n] ? `Port ${n} (${PORT_NAMES[n]})` : `Port ${n}`);

/** A label on the left, its value on the right. */
export function Fact({ label, value }: { label: string; value: string }) {
  return <Row title={label} trailing={<Text tone="muted">{value}</Text>} />;
}

const events = [
  {
    message: 'Blocked connection to telemetry.example.com',
    detail: '3 attempts',
    port: 443,
    icon: 'slash',
    intent: 'needsSetup',
    time: '09:22',
  },
  {
    message: 'You allowed github.com',
    detail: 'For now',
    port: 22,
    icon: 'check',
    intent: 'ready',
    time: '09:19',
  },
  {
    message: `You allowed ${site}`,
    detail: 'Always',
    port: 443,
    icon: 'check',
    intent: 'ready',
    time: '09:18',
  },
  {
    message: 'You denied uploads.example.com',
    detail: 'Denied',
    port: 443,
    icon: 'x',
    intent: 'needsSetup',
    time: '09:11',
  },
] as const;

/** Logs: one sentence per event; tapping opens its details. */
export function NetworkEvents({ limit }: { limit?: number }) {
  return events
    .slice(0, limit)
    .map((event) => (
      <Row
        key={event.time}
        title={event.message}
        subtitle={`${port(event.port)} · ${event.detail} · ${event.time}`}
        leading={{ icon: event.icon, intent: event.intent }}
        onPress={ignore}
        navigates
      />
    ));
}

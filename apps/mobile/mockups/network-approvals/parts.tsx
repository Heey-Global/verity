import type { AuditEvent, ProjectEgressPolicy, VerityClient } from '@verity/mobile';

export const projectId = 'shop-app';
export const sessionId = 'session-1';
const now = Date.now();
const minutes = (n: number) => now - n * 60_000;
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${String(n)}`;

const target = (host: string, port: number) => ({ host, protocol: 'tcp' as const, port });

export const pendingPolicy: ProjectEgressPolicy = {
  revision: 12,
  protection: 'on',
  sandboxProtection: 'protected',
  requests: {
    [uuid(1)]: {
      id: uuid(1),
      target: target('registry.npmjs.org', 443),
      revision: 12,
      requestedBy: ['sandbox'],
      createdAt: minutes(1),
      expiresAt: null,
      status: 'pending',
      sandboxGeneration: 'gen-4',
    },
  },
  grants: [],
};

export const settingsPolicy: ProjectEgressPolicy = {
  ...pendingPolicy,
  requests: {
    ...pendingPolicy.requests,
    [uuid(2)]: {
      id: uuid(2),
      target: target('uploads.example.com', 443),
      revision: 9,
      requestedBy: ['sandbox'],
      createdAt: minutes(40),
      expiresAt: null,
      status: 'denied',
      decidedBy: 'anna',
      decidedAt: minutes(38),
    },
  },
  grants: [
    {
      id: uuid(3),
      target: target('github.com', 443),
      approvedBy: 'anna',
      approvedAt: minutes(90),
      expiresAt: null,
    },
    {
      id: uuid(4),
      target: target('github.com', 22),
      approvedBy: 'anna',
      approvedAt: minutes(20),
      expiresAt: null,
      lifetime: { sessionId, sandboxGeneration: 'gen-4' },
    },
    {
      id: uuid(5),
      target: target('db.example.com', 5432),
      approvedBy: 'anna',
      approvedAt: minutes(60),
      expiresAt: null,
    },
  ],
};

const event = (
  n: number,
  kind: string,
  host: string,
  port: number,
  ago: number,
  extra: Partial<AuditEvent> = {},
  payload: Record<string, unknown> = {},
): AuditEvent => ({
  eventId: `event-${String(n)}`,
  operationId: `operation-${String(n)}`,
  kind,
  domain: 'network',
  recordedAt: new Date(minutes(ago)).toISOString(),
  project: { id: projectId, label: 'Shop App' },
  imageId: null,
  payload: { host, port, protocol: 'tcp', ...payload },
  initiator: { kind: 'user', isRequester: true },
  ...extra,
});

export const networkEvents: AuditEvent[] = [
  event(1, 'network.requested', 'registry.npmjs.org', 443, 1, {
    initiator: { kind: 'system', trigger: 'sandbox' },
  }),
  event(2, 'network.allowed', 'github.com', 22, 20, {}, { expiresAt: null, duration: 'for_now' }),
  event(3, 'network.denied', 'uploads.example.com', 443, 38),
  event(4, 'network.allowed', 'db.example.com', 5432, 60, {}, { expiresAt: null }),
  event(5, 'network.allowed', 'github.com', 443, 90, {}, { expiresAt: null }),
];

const idle = () => Promise.resolve();

/** A client that serves the sample policy; decisions do nothing. */
export function sampleClient(policy: ProjectEgressPolicy): VerityClient {
  return {
    getProjectEgress: () => Promise.resolve(policy),
    projectNetworkActivity: () =>
      Promise.resolve({ events: networkEvents, nextBefore: null, oldestRecordedAt: null }),
    decideProjectEgress: idle,
    reopenProjectEgress: idle,
    revokeProjectEgress: idle,
    setProjectEgressHostBlocked: idle,
  } as unknown as VerityClient;
}

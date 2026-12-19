import type { VerityClient } from '@verity/mobile';

jest.mock('./remoteControlTransport', () => ({
  directRouteKnownReachable: jest.fn(() => true),
  testRemoteControlForUrl: jest.fn(),
}));
import {
  lastConnectionCheck,
  resetConnectionCheck,
  runConnectionCheck,
  type ConnectionCheckDeps,
  redactDetail,
} from './connectionCheck';
import type { VerityServerProfile } from './serverProfile';

const relayProfile = {
  serverId: 'server',
  activeUrl: 'https://core.example',
  endpoints: [{ url: 'https://core.example', transport: 'direct', tlsPin: 'pin' }],
  remoteControl: {
    uplinkOrigin: 'https://uplink.example',
    installationId: 'installation',
    installationHandle: 'handle',
  },
} as unknown as VerityServerProfile;
const directProfile = { ...relayProfile, remoteControl: undefined } as VerityServerProfile;

function client(health: () => Promise<unknown>): VerityClient {
  return { getHealth: jest.fn(health) } as unknown as VerityClient;
}
let clock = 1_000;
const base = (profile: VerityServerProfile | null): ConnectionCheckDeps => ({
  now: () => clock,
  profile: () => profile,
  timeoutMs: 50,
});
afterEach(() => {
  resetConnectionCheck();
  clock = 1_000;
});

it('answers with the route and latency when the server answers', async () => {
  const result = await runConnectionCheck(
    client(async () => {
      clock += 38;
      return { status: 'ok' };
    }),
    { ...base(relayProfile), directKnown: () => false },
  );
  expect(result).toMatchObject({ ok: true, route: 'relay', latencyMs: 38, hops: [] });
  expect(lastConnectionCheck()).toBe(result);
});

it('blames the server alone on a direct-only connection', async () => {
  const result = await runConnectionCheck(
    client(() => Promise.reject(new Error('offline'))),
    base(directProfile),
  );
  expect(result.ok).toBe(false);
  expect(result.hops).toEqual([{ id: 'server', state: 'failed' }]);
  expect(result.detail).toContain('offline');
});

it('does not blame the server when the relay itself is out of reach', async () => {
  const testRelay = jest.fn();
  const result = await runConnectionCheck(
    client(() => Promise.reject(new Error('offline'))),
    {
      ...base(relayProfile),
      reachRelay: async () => false,
      testRelay,
    },
  );
  // Without the relay nothing can be said about the phone or the server.
  expect(result.hops).toEqual([
    { id: 'phone', state: 'unknown' },
    { id: 'relay', state: 'failed' },
    { id: 'server', state: 'unknown' },
  ]);
  expect(testRelay).not.toHaveBeenCalled();
});

it('marks the server when the relay answers but the server does not', async () => {
  const result = await runConnectionCheck(
    client(() => Promise.reject(new Error('offline'))),
    {
      ...base(relayProfile),
      reachRelay: async () => true,
      testRelay: async () => ({ ready: false, detail: 'probe (Core did not answer)' }),
    },
  );
  expect(result.hops).toEqual([
    { id: 'phone', state: 'ok' },
    { id: 'relay', state: 'ok' },
    { id: 'server', state: 'failed' },
  ]);
  expect(result.detail).toContain('Core did not answer');
});

it('counts a health check that never answers as a failure', async () => {
  const result = await runConnectionCheck(
    client(() => new Promise(() => undefined)),
    base(directProfile),
  );
  expect(result.ok).toBe(false);
  expect(result.detail).toContain('No answer within 50 ms');
});

// The relay carrying the request is good news, but the usual way failed;
// dropping that reason would hide the problem the person came with.
it('keeps the failure of the usual way when only the relay gets through', async () => {
  const result = await runConnectionCheck(
    client(() => Promise.reject(new Error('timed out'))),
    {
      ...base(relayProfile),
      reachRelay: async () => true,
      testRelay: async () => ({ ready: true, detail: 'ok' }),
    },
  );
  expect(result).toMatchObject({ ok: true, route: 'relay' });
  expect(result.detail).toContain('timed out');
});

// The detail goes into a report that may be handed to an AI provider.
it('leaves addresses and installation identifiers out of the reason', async () => {
  const result = await runConnectionCheck(
    client(() =>
      Promise.reject(new Error('fetch https://core.example/api/health failed for core.example')),
    ),
    {
      ...base(relayProfile),
      reachRelay: async () => true,
      testRelay: async () => ({ ready: false, detail: 'handle_x at uplink.example: installation' }),
    },
  );
  expect(result.detail).not.toMatch(/core\.example|uplink\.example|installation|handle/);
  expect(result.detail).toContain('failed');
});

it('finds a host with its port and in any case', () => {
  const profile = {
    ...relayProfile,
    activeUrl: 'https://core.example:8443',
    endpoints: [{ url: 'https://core.example:8443', transport: 'direct', tlsPin: 'pin' }],
  } as unknown as VerityServerProfile;
  const text = redactDetail('CORE.EXAMPLE:8443 refused; core.example timed out', profile);
  expect(text).not.toMatch(/core\.example/i);
});

it('leaves out addresses the profile does not know', () => {
  const text = redactDetail(
    'ECONNREFUSED 192.168.1.5:443, fe80::1:2:3 and proxy.local.example:8080 failed',
    null,
  );
  expect(text).not.toMatch(/192\.168|fe80|proxy\.local/);
  expect(text).toContain('ECONNREFUSED');
});

it('keeps the newer result when an older check finishes last', async () => {
  let fail!: (error: Error) => void;
  const slow = runConnectionCheck(
    client(() => new Promise((_, reject) => (fail = reject))),
    base(directProfile),
  );
  const fast = await runConnectionCheck(
    client(async () => ({ status: 'ok' })),
    base(directProfile),
  );
  fail(new Error('late'));
  await slow;
  expect(lastConnectionCheck()).toBe(fast);
});

it('leaves out host names without a port', () => {
  expect(redactDetail('getaddrinfo ENOTFOUND proxy.corp.example', null)).toBe(
    'getaddrinfo ENOTFOUND <address>',
  );
});

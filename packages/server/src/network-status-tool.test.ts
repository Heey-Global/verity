import { describe, expect, it, vi } from 'vitest';
import type { EgressPolicy, EventStore } from '@verity/store';
import { createNetworkStatusTool, networkDestinationStatus } from './network-status-tool.js';
import { ControlPlaneSessionAuthorityError } from './session-handoff-tool.js';

const NOW = 1_000_000;
const target = { host: 'example.com', protocol: 'tcp' as const, port: 443 };
const policy = (patch: Partial<EgressPolicy> = {}): EgressPolicy => ({
  revision: 3,
  requests: {},
  grants: [],
  ...patch,
});
const grant = (patch: Partial<EgressPolicy['grants'][number]> = {}) => ({
  id: 'g',
  target,
  approvedBy: 'user',
  approvedAt: 1,
  expiresAt: null,
  ...patch,
});
const request = (patch: Partial<EgressPolicy['requests'][string]> = {}) => ({
  id: 'r',
  target,
  revision: 3,
  requestedBy: ['sandbox'],
  createdAt: 10,
  expiresAt: null,
  status: 'pending' as const,
  ...patch,
});

describe('networkDestinationStatus', () => {
  const status = (p: EgressPolicy, generation: string | undefined = 'g1') =>
    networkDestinationStatus(p, target, NOW, generation);

  it('lets a host block win over a standing grant', () => {
    // A blocked host keeps old grants in some stored states; the agent must still
    // hear "blocked", or it would retry a destination nobody may reach.
    expect(
      status(
        policy({
          grants: [grant()],
          blockedHosts: { 'example.com': { blockedBy: 'user', blockedAt: 1 } },
        }),
      ),
    ).toBe('blocked');
  });

  it('distinguishes permanent, expired and revoked grants', () => {
    expect(status(policy({ grants: [grant()] }))).toBe('allowed');
    expect(status(policy({ grants: [grant({ expiresAt: NOW + 1 })] }))).toBe('allowed');
    expect(status(policy({ grants: [grant({ expiresAt: NOW - 1 })] }))).toBe('not_requested');
    expect(status(policy({ grants: [grant({ revokedAt: 5 })] }))).toBe('not_requested');
    expect(status(policy({ grants: [grant({ expiredAt: 5 })] }))).toBe('not_requested');
  });

  it('reports a live temporary grant to every session of the sandbox', () => {
    // Admission matches temporary grants by sandbox generation, not by session: an
    // agent in another session can connect and must not be told to wait for approval.
    const lifetime = { sessionId: 'session-a', sandboxGeneration: 'g1' };
    expect(status(policy({ grants: [grant({ expiresAt: 0, lifetime })] }))).toBe('allowed_for_now');
    expect(status(policy({ grants: [grant({ expiresAt: 0, lifetime, expiredAt: 5 })] }))).toBe(
      'not_requested',
    );
  });

  it('ignores a temporary grant of a retired sandbox that was never expired', () => {
    // Expiring a retired generation's rules can fail after the host retired it. Admission
    // then refuses the grant, so the agent must not be told the destination is allowed.
    const lifetime = { sessionId: 'session-a', sandboxGeneration: 'g1' };
    const p = policy({ grants: [grant({ expiresAt: 0, lifetime })] });
    expect(status(p, 'g2')).toBe('not_requested');
    expect(networkDestinationStatus(p, target, NOW, undefined)).toBe('not_requested');
  });

  it('never matches another port or protocol of the same host', () => {
    expect(status(policy({ grants: [grant({ target: { ...target, port: 80 } })] }))).toBe(
      'not_requested',
    );
    expect(status(policy({ grants: [grant({ target: { ...target, protocol: 'udp' } })] }))).toBe(
      'not_requested',
    );
  });

  it('reads the newest request and treats a stale pending card as not requested', () => {
    expect(status(policy({ requests: { r: request() } }))).toBe('pending');
    expect(status(policy({ requests: { r: request({ revision: 2 }) } }))).toBe('not_requested');
    expect(
      status(
        policy({
          requests: {
            old: request({ id: 'old', createdAt: 5, status: 'denied' }),
            r: request({ createdAt: 10 }),
          },
        }),
      ),
    ).toBe('pending');
    expect(status(policy({ requests: { r: request({ status: 'denied' }) } }))).toBe('denied');
  });
});

describe('createNetworkStatusTool', () => {
  const setup = (projectId = 'project-a') => {
    const readForAdmission = vi.fn().mockResolvedValue(policy({ requests: { r: request() } }));
    const store = {
      getSession: vi.fn().mockResolvedValue({ id: 'session-a', projectId }),
      getProject: vi.fn().mockResolvedValue({ id: 'project-a' }),
      projectEgress: { readForAdmission },
    } as unknown as Pick<EventStore, 'getSession' | 'getProject' | 'projectEgress'>;
    const sandboxProtection = vi.fn().mockResolvedValue('protected' as const);
    const tool = createNetworkStatusTool({
      eventStore: store,
      projectSandboxProtection: sandboxProtection,
      projectEgressGeneration: async () => 'g1',
      now: () => NOW,
    });
    return { tool, readForAdmission, sandboxProtection };
  };
  const input = (requestPatch: Record<string, unknown> = {}) => ({
    projectId: 'project-a',
    sessionId: 'session-a',
    turnId: 't',
    request: { action: 'status', host: 'Example.COM.', port: 443, ...requestPatch },
  });

  it('reads the calling project with a canonical target', async () => {
    const { tool, readForAdmission } = setup();
    await expect(tool.invoke(input())).resolves.toEqual({
      target,
      status: 'pending',
      sandbox: 'protected',
      note: expect.stringContaining('retry only after approval'),
    });
    expect(readForAdmission).toHaveBeenCalledWith('project-a');
  });

  it('refuses a session that no longer belongs to the calling project', async () => {
    const { tool, readForAdmission } = setup('project-b');
    await expect(tool.invoke(input())).rejects.toBeInstanceOf(ControlPlaneSessionAuthorityError);
    // A project named in the arguments is refused by the schema, never followed.
    await expect(setup().tool.invoke(input({ projectId: 'project-b' }))).rejects.toThrow();
    expect(readForAdmission).not.toHaveBeenCalled();
  });

  it('refuses URLs and wildcards instead of guessing a host', async () => {
    const { tool, readForAdmission } = setup();
    await expect(tool.invoke(input({ host: 'https://example.com/x' }))).rejects.toBeInstanceOf(
      ControlPlaneSessionAuthorityError,
    );
    await expect(tool.invoke(input({ host: '*.example.com' }))).rejects.toBeInstanceOf(
      ControlPlaneSessionAuthorityError,
    );
    expect(readForAdmission).not.toHaveBeenCalled();
  });

  it('reports an unknown sandbox when the runtime cannot tell', async () => {
    const { tool, sandboxProtection } = setup();
    sandboxProtection.mockRejectedValueOnce(new Error('docker down'));
    await expect(tool.invoke(input())).resolves.toMatchObject({ sandbox: 'unknown' });
  });

  it('never calls a saved approval allowed while the sandbox does not have it', async () => {
    const readForAdmission = vi.fn().mockResolvedValue(policy({ grants: [grant()] }));
    const destinations = vi.fn().mockResolvedValue(['dns_failed']);
    const tool = createNetworkStatusTool({
      eventStore: {
        getSession: vi.fn().mockResolvedValue({ id: 'session-a', projectId: 'project-a' }),
        getProject: vi.fn().mockResolvedValue({ id: 'project-a' }),
        projectEgress: { readForAdmission },
      } as unknown as Pick<EventStore, 'getSession' | 'getProject' | 'projectEgress'>,
      projectSandboxProtection: async () => 'protected',
      projectEgressGeneration: async () => 'g1',
      projectEgressDestinations: destinations,
      now: () => NOW,
    });
    await expect(tool.invoke(input())).resolves.toMatchObject({
      status: 'allowed_not_active',
      reason: 'dns_failed',
      note: expect.stringContaining('Another approval does not help'),
    });
    expect(destinations).toHaveBeenCalledWith(
      { projectId: 'project-a', containerGeneration: 'g1' },
      [target],
    );
    // The fence drops local addresses for good, so the agent must not wait for them.
    const nas = { ...target, host: '192.168.1.20' };
    readForAdmission.mockResolvedValueOnce(policy({ grants: [grant({ target: nas })] }));
    await expect(tool.invoke(input({ host: nas.host }))).resolves.toMatchObject({
      status: 'allowed_not_active',
      reason: 'local_network',
    });
    destinations.mockResolvedValue(['active']);
    await expect(tool.invoke(input())).resolves.toMatchObject({ status: 'allowed' });
    // An older host cannot tell; the saved rule is then all there is to report.
    destinations.mockRejectedValue(new Error('protocol_mismatch'));
    await expect(tool.invoke(input())).resolves.toMatchObject({ status: 'allowed' });
  });
});

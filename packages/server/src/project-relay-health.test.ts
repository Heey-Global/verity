import type { ProjectRecord } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';

import type { GhTokenCapabilityRegistry } from './github-token-broker.js';
import { probeRelayHealth, type RelayHealthHost } from './project-relay-health.js';
import {
  originalSandbox,
  ProjectRelayLifecycle,
  type ProjectRelayBinding,
} from './project-relay-lifecycle.js';
import type { SigningCapabilityRegistry } from './signing-capability.js';

const USER = '00000000-0000-4000-8000-000000000001';
const GENERATION = 'generation-1';

const binding: ProjectRelayBinding = {
  projectId: 'p1',
  userId: USER,
  projectDefault: true,
  owner: 'heey-global',
  repo: 'verity',
  containerGeneration: GENERATION,
  claudeGateway: { host: 'gateway.internal', port: 9443 },
};

function project(state: ProjectRecord['state']): ProjectRecord {
  return { id: 'p1', state } as ProjectRecord;
}

/** A real lifecycle behind the same control surface the server wires, so the
 *  probe's side effects land where a later wake would trip over them. */
function relay() {
  const listener = (socketPath: string) => ({
    socketPath,
    identity: {
      projectId: 'p1',
      userId: USER,
      projectDefault: true,
      containerGeneration: GENERATION,
    },
    close: async () => undefined,
  });
  const lifecycle = new ProjectRelayLifecycle({
    signingCapabilities: {
      issue: async () => 'sign-cap',
      resolve: vi.fn(),
      revokeProject: async () => undefined,
      revokeSandbox: async () => undefined,
    } satisfies SigningCapabilityRegistry,
    githubCapabilities: {
      issue: async () => 'gh-cap',
      resolve: vi.fn(),
      revokeProject: async () => undefined,
      revokeSandbox: async () => undefined,
    } satisfies GhTokenCapabilityRegistry,
    startBrokerListener: async () => listener('/run/broker.sock'),
    startClaudeListener: async () => listener('/run/claude.sock'),
    startRelay: async () => ({ quiesce: async () => undefined, close: async () => undefined }),
    defaultSandboxUser: async () => USER,
  });
  const resume = vi.fn(async (b: ProjectRelayBinding) => {
    await lifecycle.resume(b);
    return true;
  });
  const control: RelayHealthHost['projectRelay'] = {
    isHealthy: async ({ sandbox, containerGeneration }) =>
      lifecycle.isActive(sandbox, containerGeneration),
    resume,
  };
  return { lifecycle, control, resume };
}

function host(
  control: RelayHealthHost['projectRelay'],
  state: ProjectRecord['state'],
): RelayHealthHost {
  return {
    projectRelay: control,
    currentProject: async () => project(state),
    relayBinding: async () => binding,
  };
}

describe('probeRelayHealth', () => {
  it('adopts the relay of an active sandbox this process no longer holds', async () => {
    const { lifecycle, control, resume } = relay();
    await expect(
      probeRelayHealth(host(control, 'active'), project('active'), GENERATION),
    ).resolves.toBe(true);
    expect(resume).toHaveBeenCalledOnce();
    expect(lifecycle.isActive(originalSandbox('p1'), GENERATION)).toBe(true);
  });

  // The caller's record is a snapshot (the reconciler lists projects before its
  // pass); the probe must judge by the project's current state. Adopting a slept
  // relay made every later wake fail with "project relay already active".
  it.each(['sleeping_starting', 'sleeping', 'waking'] as const)(
    'leaves the relay of a %s project to sleep and wake',
    async (state) => {
      const { lifecycle, control, resume } = relay();
      await lifecycle.start(binding);
      await lifecycle.sleep(originalSandbox('p1'));

      await expect(
        probeRelayHealth(host(control, state), project('active'), GENERATION),
      ).resolves.toBeUndefined();
      expect(resume).not.toHaveBeenCalled();
      expect(lifecycle.isActive(originalSandbox('p1'))).toBe(false);
      await expect(lifecycle.reactivate(binding)).resolves.toMatchObject({
        signingCapability: 'sign-cap',
      });
    },
  );

  // The caller's snapshot can outlive the project. Adopting its relay then would
  // hold a generation deprovision just released, out of the relay GC's reach.
  it('does not adopt the relay of a project that no longer exists', async () => {
    const { lifecycle, control, resume } = relay();
    const gone: RelayHealthHost = {
      ...host(control, 'active'),
      currentProject: async () => undefined,
    };
    await expect(probeRelayHealth(gone, project('active'), GENERATION)).resolves.toBeUndefined();
    expect(resume).not.toHaveBeenCalled();
    expect(lifecycle.heldRelays()).toEqual([]);
  });

  it('reads unknown, not unhealthy, when the probe itself fails', async () => {
    const control: RelayHealthHost['projectRelay'] = {
      isHealthy: async () => {
        throw new Error('docker unavailable');
      },
    };
    await expect(
      probeRelayHealth(host(control, 'active'), project('active'), GENERATION),
    ).resolves.toBeUndefined();
  });
});

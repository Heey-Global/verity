import { afterEach, expect, it, vi } from 'vitest';
import { ProjectEgressHealthError } from '../../../packages/server/src/project-egress-health.js';
import type {
  ProjectEgressHostRequest,
  ProjectEgressHostResponse,
} from '../../../packages/server/src/project-egress-host.js';
import { ProjectEgressLifecycle } from '../../../packages/server/src/project-egress-lifecycle.js';
import { holdReconnect } from './boot-reconnect-hold.js';

afterEach(() => vi.useRealTimers());

it('keeps the live Server from reconnecting until the revocation was measured', async () => {
  vi.useFakeTimers();
  const identity = { projectId: 'project', containerGeneration: 'generation' };
  const binding = { projectId: 'project', generation: 'generation' };
  let crashed = false;
  let held = false;
  const reconnects: ProjectEgressHostRequest[] = [];
  const revocations: ProjectEgressHostRequest[] = [];
  const host = async (input: ProjectEgressHostRequest): Promise<ProjectEgressHostResponse> => {
    const reply = (value: object) => value as ProjectEgressHostResponse;
    switch (input.operation) {
      case 'health':
        return reply({ state: 'health', packetEnforcement: true });
      case 'current':
        return reply({ state: 'current', projectId: 'project', binding });
      case 'connect':
        if (input.restoredOnly) reconnects.push(input);
        crashed = false;
        return reply({
          state: 'connected',
          generation: 'generation',
          relayAddress: '192.0.2.2',
          directAuthority: true,
        });
      case 'revoke-direct':
        revocations.push(input);
        return reply({ state: 'direct-revoked', generation: 'generation' });
      case 'refresh-direct':
        if (crashed) throw new ProjectEgressHealthError('service_unreachable');
        return reply({ state: 'direct-refreshed', generation: 'generation' });
      default:
        throw new Error(`Unexpected operation ${input.operation}`);
    }
  };
  const lifecycle = new ProjectEgressLifecycle(
    holdReconnect(host, () => held),
    { createEgressNetwork: () => Promise.reject(new Error('unused')) },
  );
  await lifecycle.connect(identity);

  held = true;
  crashed = true;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(revocations).not.toHaveLength(0);
  expect(reconnects).toHaveLength(0);

  // A hold that outlived its release would hide a Server that never recovers.
  held = false;
  await vi.advanceTimersByTimeAsync(6_000);
  expect(reconnects).toHaveLength(1);
  await lifecycle.close();
});

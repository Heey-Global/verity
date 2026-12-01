import { join } from 'node:path';

import { requestRunnerSupervisor } from '@verity/session';

/** Read-only probes the Server runs against a Sandbox's Runner supervisor socket. */

export async function readSupervisorStackHealth(runtimePath: string): Promise<boolean | undefined> {
  const socketPath = join(runtimePath, 'supervisor.sock');
  try {
    const response = await requestRunnerSupervisor(socketPath, { kind: 'stack-health' }, 2_000);
    return response.stackHealthVersion === 1 ? response.healthy === true : undefined;
  } catch (error) {
    // Old images keep their existing recovery path at a bounded cadence. Transport
    // errors must still cause repair rather than being mistaken for compatibility.
    if (error instanceof Error && /unknown supervisor request/u.test(error.message)) {
      await requestRunnerSupervisor(socketPath, { kind: 'status' }, 2_000);
      return undefined;
    }
    return false;
  }
}

/** The Runner's own verdict on script isolation, or `undefined` when it gives none. */
export async function readSupervisorScriptIsolation(
  runtimePath: string,
): Promise<boolean | undefined> {
  try {
    const status = await requestRunnerSupervisor(
      join(runtimePath, 'supervisor.sock'),
      { kind: 'status' },
      2_000,
    );
    return typeof status['scriptIsolation'] === 'boolean' ? status['scriptIsolation'] : undefined;
  } catch {
    // An unreachable supervisor is repaired by the stack-health path. Read as broken
    // here, one Docker hiccup would rebuild a working Sandbox outside the drift budget.
    return undefined;
  }
}

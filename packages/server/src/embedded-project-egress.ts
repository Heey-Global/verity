import { readFileSync } from 'node:fs';
import type { DockerClient } from './docker.js';
import type { SandboxGenerationRef } from './internal-listener.js';
import { createProjectEgressHostClient } from './project-egress-host-client.js';
import { projectEgressUnreachable } from './project-egress-health.js';
import { ProjectEgressLifecycle } from './project-egress-lifecycle.js';

export function createEmbeddedProjectEgress(
  socketPath: string | undefined,
  keyPath: string | undefined,
  docker: Pick<DockerClient, 'createEgressNetwork'>,
  onRetired: (identity: SandboxGenerationRef) => Promise<void>,
  onUnreachable?: () => void,
): ProjectEgressLifecycle | undefined {
  if (socketPath === undefined || keyPath === undefined) return undefined;
  try {
    const command = createProjectEgressHostClient({
      socketPath,
      token: () => readFileSync(keyPath, 'utf8').trim(),
    });
    return new ProjectEgressLifecycle(
      async (input, deadline) => {
        try {
          return await command(input, deadline);
        } catch (error) {
          // The probe reports its own result; any other command that cannot reach the
          // service proves a displayed `ready` wrong.
          if (input.operation !== 'health' && projectEgressUnreachable(error)) onUnreachable?.();
          throw error;
        }
      },
      docker,
      true,
      onRetired,
    );
  } catch {
    // Unavailable protection is reported without refusing the Server start.
    console.warn('verity: host egress service configuration is invalid');
    return undefined;
  }
}

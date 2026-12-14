import { readFileSync } from 'node:fs';
import type { DockerClient } from './docker.js';
import type { SandboxGenerationRef } from './internal-listener.js';
import { createProjectEgressHostClient } from './project-egress-host-client.js';
import { ProjectEgressLifecycle } from './project-egress-lifecycle.js';

export function createEmbeddedProjectEgress(
  socketPath: string | undefined,
  keyPath: string | undefined,
  docker: Pick<DockerClient, 'createEgressNetwork'>,
  onRetired: (identity: SandboxGenerationRef) => Promise<void>,
): ProjectEgressLifecycle | undefined {
  if (socketPath === undefined || keyPath === undefined) return undefined;
  try {
    return new ProjectEgressLifecycle(
      createProjectEgressHostClient({
        socketPath,
        token: () => readFileSync(keyPath, 'utf8').trim(),
      }),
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

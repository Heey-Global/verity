import { describe, expect, it } from 'vitest';
import type { DockerClient } from './docker.js';
import { createEmbeddedCodeReview } from './embedded-code-review.js';
import { DEFAULT_AGENT_SEED_SOURCE } from './sandbox-standard-mounts.js';

const config = {
  hostCloneRoot: '/data/workspaces',
  dataVolume: 'verity-data',
  dataVolumeRoot: '/data',
};
const docker = {} as DockerClient;

describe('createEmbeddedCodeReview', () => {
  // The review steps run from the seed new sandboxes get: the provisioner's
  // host path, with the provisioner's default.
  it('runs reviews from the agent-seed the provisioner hands sandboxes', () => {
    const configured = createEmbeddedCodeReview(
      { ...config, agentSeedHostPath: '/srv/verity/agent-seed/.current' },
      docker,
      () => undefined,
    );
    expect(configured.codeReview?.agentSeedHostDir).toBe('/srv/verity/agent-seed/.current');
    const unset = createEmbeddedCodeReview(config, docker, () => undefined);
    expect(unset.codeReview?.agentSeedHostDir).toBe(DEFAULT_AGENT_SEED_SOURCE);
    expect(DEFAULT_AGENT_SEED_SOURCE.startsWith('/')).toBe(true);
  });
});

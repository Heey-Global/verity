import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { RUNNER_BROKER_CAPABILITIES } from '../packages/server/src/provisioner.js';

const probe = readFileSync(
  new URL('./probes/script-sandbox-gvisor/run.sh', import.meta.url),
  'utf8',
);
const workflow = readFileSync(
  new URL('../.github/workflows/secret-job-worker.yml', import.meta.url),
  'utf8',
);

// The probe is the only check that starts the helper under the real runtime. If its
// container drifts from the project Sandbox's spec, it keeps passing while production
// Sandboxes fail, which is exactly how the gVisor seccomp change reached every turn.
describe('script sandbox gVisor probe', () => {
  it('runs with exactly the capabilities a project Sandbox holds', () => {
    const added = [...probe.matchAll(/--cap-add ([A-Z_]+)/g)].map((match) => match[1]);
    expect(added.sort()).toEqual([...RUNNER_BROKER_CAPABILITIES].sort());
    expect(probe).toMatch(/--cap-drop ALL/);
    expect(probe).toMatch(/--security-opt no-new-privileges=true/);
    expect(probe).toMatch(/--runtime runsc-project/);
    expect(probe).toMatch(/--security-opt "seccomp=\$profile"/);
    expect(probe).toMatch(/--user 1000:1000/);
  });

  it('runs on every gVisor bump and on every change to the helper or its profile', () => {
    for (const path of [
      'deploy/gvisor/versions.env',
      'features/verity-sandbox-toolkit/bin/verity-script-sandbox.c',
      'features/verity-sandbox-toolkit/prebuilt/**',
      'packages/server/src/project-sandbox-seccomp*',
      'packages/server/src/seccomp/**',
      'scripts/probes/script-sandbox-gvisor/**',
    ])
      expect(workflow).toContain(`- '${path}'`);
    expect(workflow).toContain('scripts/probes/script-sandbox-gvisor/run.sh "$profile"');
    expect(workflow).toContain('project-sandbox-seccomp.js');
  });
});

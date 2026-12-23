import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Step = { id?: string; if?: string; run?: string; with?: Record<string, string> };
type Job = { needs?: string; if?: string; steps: Step[] };

const workflow = parse(readFileSync('.github/workflows/project-egress-boot.yml', 'utf8')) as {
  on: Record<string, { paths?: string[] }>;
  jobs: Record<string, Job>;
};

describe('project egress boot workflow', () => {
  it('reports the existing KVM jobs and runs the independent checks after classification', () => {
    expect(workflow.on.pull_request).toBeDefined();
    expect(workflow.on.pull_request?.paths).toBeUndefined();
    expect(workflow.on.workflow_dispatch).toBeDefined();
    for (const [job, output] of [
      ['boot-evidence-tests', 'evidence'],
      ['boot-vm-preflight', 'preflight'],
      ['boot-retained-topology', 'topology'],
    ] as const) {
      expect(workflow.jobs[job]?.needs).toBe('changed-inputs');
      // A classifier failure leaves outputs empty and must still run the checks.
      expect(workflow.jobs[job]?.if).toBe(
        `\${{ !cancelled() && needs.changed-inputs.outputs.${output} != 'false' }}`,
      );
    }
    expect(
      workflow.jobs['boot-evidence-tests']?.steps.some((step) => step.run?.includes('/dev/kvm')),
    ).toBe(false);
  });

  it('checks the pinned image before either guest runs and retains separate evidence', () => {
    for (const [job, probe, artifact] of [
      ['boot-vm-preflight', 'boot-vm.py', 'project-egress-boot-evidence'],
      ['boot-retained-topology', 'boot-proof.py', 'project-egress-boot-proof'],
    ] as const) {
      const steps = workflow.jobs[job]!.steps;
      const cache = steps.findIndex((step) => step.with?.path?.endsWith('/egress-base.img'));
      const verify = steps.findIndex((step) => step.run?.includes('boot-download-image.sh'));
      const execute = steps.findIndex((step) => step.run?.includes(probe));
      expect(cache).toBeGreaterThanOrEqual(0);
      expect(verify).toBeGreaterThan(cache);
      expect(execute).toBeGreaterThan(verify);
      expect(steps[cache]?.with?.key).toContain(
        "hashFiles('scripts/probes/project-egress/vm-pins.env')",
      );
      expect(steps.find((step) => step.with?.name === artifact)?.if).toBe('always()');
    }
  });

  it('only skips compilation on an exact cache hit for tracked build inputs', () => {
    const steps = workflow.jobs['boot-retained-topology']!.steps;
    const fingerprint = steps.find((step) => step.id === 'typescript-inputs')?.run;
    for (const input of ['packages', 'package-lock.json', 'tsconfig.base.json']) {
      expect(fingerprint).toContain(input);
    }
    const cache = steps.findIndex((step) => step.id === 'typescript-cache');
    const compile = steps.findIndex((step) => step.run?.includes('tsc -b packages/server'));
    expect(cache).toBeGreaterThanOrEqual(0);
    expect(compile).toBeGreaterThan(cache);
    expect(steps[cache]?.with?.key).toContain('steps.typescript-inputs.outputs.digest');
    expect(steps[cache]?.with?.['restore-keys']).toBeUndefined();
    expect(steps[compile]?.if).toBe("steps.typescript-cache.outputs.cache-hit != 'true'");
  });
});

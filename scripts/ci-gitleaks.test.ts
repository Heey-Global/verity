import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

type Step = { name?: string; uses?: string; if?: string; env?: Record<string, string> };
type Job = { steps?: Step[] };

const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
  jobs: Record<string, Job>;
};

// scripts/secret-scan-hook.test.ts skips its real-scanner cases without a
// gitleaks binary; CI must provide one wherever that suite runs.
describe('gitleaks in the CI test jobs', () => {
  it('installs it before the contract suites and requires it there', () => {
    const steps = ci.jobs['contract-test']?.steps ?? [];
    const install = steps.findIndex((step) => step.uses === './.github/actions/gitleaks');
    const run = steps.findIndex((step) => step.name === 'Run repository contract suites');
    expect(install).toBeGreaterThan(-1);
    expect(install).toBeLessThan(run);
    expect(steps[run]?.env?.VERITY_REQUIRE_GITLEAKS).toBe('1');
  });

  it('installs and requires it in exactly the test shards that run the script suites', () => {
    const steps = ci.jobs.test?.steps ?? [];
    const install = steps.findIndex((step) => step.uses === './.github/actions/gitleaks');
    const run = steps.findIndex((step) => step.name === 'Run one isolated test shard');
    const scriptsInShard =
      "matrix.shard != 'embedded' && needs.resolve-check-plan.outputs.contract_test != 'true'";
    expect(install).toBeGreaterThan(-1);
    expect(install).toBeLessThan(run);
    expect(steps[install]?.if).toBe(scriptsInShard);
    expect(steps[run]?.env?.VERITY_REQUIRE_GITLEAKS).toBe(`\${{ ${scriptsInShard} && '1' || '' }}`);
  });

  it('pins the binary by version and checksum in one place', () => {
    const action = readFileSync('.github/actions/gitleaks/action.yml', 'utf8');
    expect(action).toContain('version=8.30.1');
    expect(action).toContain('551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb');
    expect(action).toContain('sha256sum --check --strict');
  });
});

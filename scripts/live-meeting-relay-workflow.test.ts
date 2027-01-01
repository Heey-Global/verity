import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

// A probe-only change compiles no app. Without its own switch the probe would stay green unrun.
it('runs the live meeting relay probe when only the probe changes', () => {
  const workflow = parse(readFileSync('.github/workflows/mobile-native-verify.yml', 'utf8')) as {
    on: { pull_request: { paths: string[] } };
    jobs: Record<string, { steps: { id?: string; if?: string; run?: string }[] }>;
  };
  const probe = workflow.jobs['verify-ios']?.steps.find((step) =>
    step.run?.includes('scripts/live-meeting-relay/Probe.swift'),
  );
  const detector = workflow.jobs.changes?.steps.find((step) => step.id === 'native')?.run;
  expect(workflow.on.pull_request.paths).toContain('scripts/live-meeting-relay/**');
  expect(detector).toMatch(/-- scripts\/live-meeting-relay; then\s+relay=true/u);
  expect(detector).toMatch(/\[ "\$relay" = true \]; then\s+required=true/u);
  expect(probe?.if).toContain("outputs.relay == 'true'");
});

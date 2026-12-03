import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { expect, it } from 'vitest';

it.each([
  'devcontainer-host-builder',
  'devcontainer-gvisor-probe',
  'devcontainer-gvisor-auth',
  'project-egress',
])('runs %s for changes to extracted devcontainer policy', (name) => {
  const workflow = parse(readFileSync(`.github/workflows/${name}.yml`, 'utf8')) as {
    on: { pull_request: { paths: string[] } };
  };
  expect(workflow.on.pull_request.paths).toContain(
    'packages/server/src/provisioner-devcontainer.ts',
  );
});

import { EgressDockerReadTimeoutError } from './project-egress-docker-read.js';
import { expect, it } from 'vitest';
import { DockerError } from './docker.js';
import { refreshDiagnostic, refreshStep } from './project-egress-refresh-diagnostic.js';

it('classifies a failed Docker attachment read without projecting daemon output', async () => {
  const internal = new DockerError({
    kind: 'network',
    cause: new Error('private daemon details'),
  });
  const failure: unknown = await refreshStep('docker-attachment-inspection', () => {
    throw internal;
  }).catch((error: unknown) => error);

  expect(refreshDiagnostic(failure)).toEqual({
    step: 'docker-attachment-inspection',
    failure: 'docker',
    detail: 'network',
  });
});

it('distinguishes a Docker inspection deadline from an HTTP refusal', async () => {
  const failure: unknown = await refreshStep('docker-attachment-inspection', () => {
    throw new EgressDockerReadTimeoutError();
  }).catch((error: unknown) => error);

  expect(refreshDiagnostic(failure)).toEqual({
    step: 'docker-attachment-inspection',
    failure: 'docker',
    detail: 'inspection-timeout',
  });
});

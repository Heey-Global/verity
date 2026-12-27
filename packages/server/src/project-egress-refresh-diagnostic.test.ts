import { ProjectDeadlineOperationError } from './project-egress-deadline-channel.js';
import { ProjectEgressHostRefusal } from './project-egress-health.js';
import { EgressDockerReadTimeoutError } from './project-egress-docker-read.js';
import { expect, it } from 'vitest';
import { DockerError } from './docker.js';
import { hostFailureDiagnostic, refreshDiagnostic } from './project-egress-refresh-diagnostic.js';
import { refreshStep } from './project-egress-refresh-step.js';

it('classifies a failed Docker attachment read without projecting daemon output', async () => {
  const internal = new DockerError({
    kind: 'network',
    cause: new Error('private daemon details'),
  });
  const failure: unknown = await refreshStep('docker-attachment-inspection', () => {
    throw internal;
  }).catch((error: unknown) => error);

  expect(
    refreshDiagnostic(
      new ProjectEgressHostRefusal('direct_refresh_failed', 'Refresh failed', failure),
    ),
  ).toEqual({
    step: 'docker-attachment-inspection',
    failure: 'docker',
    detail: 'network',
  });
});

it('distinguishes a Docker inspection deadline from an HTTP refusal', async () => {
  const failure: unknown = await refreshStep('docker-attachment-inspection', () => {
    throw new EgressDockerReadTimeoutError();
  }).catch((error: unknown) => error);

  expect(
    refreshDiagnostic(
      new ProjectEgressHostRefusal('direct_refresh_failed', 'Refresh failed', failure),
    ),
  ).toEqual({
    step: 'docker-attachment-inspection',
    failure: 'docker',
    detail: 'inspection-timeout',
  });
});

it('preserves the stage of a transport error nested inside a containment refusal', () => {
  const transport = new ProjectEgressHostRefusal(
    'direct_transport_inspection_failed',
    'Transport inspection failed',
    new EgressDockerReadTimeoutError(),
  );
  const refusal = new ProjectEgressHostRefusal(
    'direct_containment_failed',
    'Containment failed',
    new AggregateError([transport, new Error('Deny failed')]),
  );
  expect(refreshDiagnostic(refusal)).toMatchObject({
    step: 'transport-inspection',
    detail: 'inspection-timeout',
    recovery: [{ step: 'recovery', failure: 'error' }],
  });
});

it('names a packet deadline refusal but never forwards text that could carry data', () => {
  const failed = (reply: string) =>
    hostFailureDiagnostic(new AggregateError([new ProjectDeadlineOperationError(reply)]));
  expect(failed('Unexpected existing deadline qdisc')).toEqual({
    step: 'host-operation',
    failure: 'packet-deadline',
    detail: 'Unexpected existing deadline qdisc',
  });
  for (const reply of ["Command '['tc', 'x']' failed", 'Deadline hook 10.0.0.1', '{"a":1}'])
    expect(failed(reply)).toEqual({ step: 'host-operation', failure: 'packet-deadline' });
});

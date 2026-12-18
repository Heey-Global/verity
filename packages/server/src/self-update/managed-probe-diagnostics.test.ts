import { describe, expect, it } from 'vitest';
import { createManagedProbe } from './docker-in-place-cutover.js';
import { dockerUpdatePreparation } from './docker-update-preparation.js';
import { readManagedDeployment } from './managed-deployment.js';
import { MANAGED_SERVER_NAME } from './managed-server-owner.js';
import { beginUpdate } from './update-journal.js';
import { resumeUpdatePreparation } from './update-preparation.js';
import {
  adoptedDeployment,
  DEPLOYMENT_ID,
  ENVIRONMENT,
  newImage,
  oldImage,
} from './managed-daemon.test-helper.js';

const CANDIDATE_NAME = 'verity-managed-server-g1';

/** A failing probe of `role`, with each Server's logs telling which one was read. */
async function failedProbe(role: string): Promise<unknown> {
  const { root, daemon, oldContainerId } = await adoptedDeployment('managed-probe-diagnostics');
  await beginUpdate({
    root,
    deploymentId: DEPLOYMENT_ID,
    idempotencyKey: 'request-1',
    previousDigest: oldImage,
    targetDigest: newImage,
    currentGeneration: 0,
  });
  const journal = await resumeUpdatePreparation(
    root,
    await dockerUpdatePreparation({
      managedRoot: root,
      docker: daemon.docker,
      environment: ENVIRONMENT,
      verifyImage: async () => Promise.resolve(),
    }),
  );
  const deployment = await readManagedDeployment(root);
  if (!deployment.managed) throw new Error(deployment.reason);
  daemon.logs.set(MANAGED_SERVER_NAME, 'retained server: stuck before listening\n');
  daemon.logs.set(CANDIDATE_NAME, 'candidate server: last words before the rollback\n');
  daemon.exitCodes.set(`verity-managed-probe-${role}-g1`, 1);
  return createManagedProbe(daemon.docker, deployment, journal)(
    {
      candidateGeneration: 1,
      candidateContainerId: journal.candidate!.containerId,
      oldContainerId,
    },
    role,
    1000,
    MANAGED_SERVER_NAME,
    oldImage,
  ).then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe('managed readiness probe diagnostics', () => {
  it('shows the retained Server when a rollback probe fails', async () => {
    // The candidate stopped writing before the rollback restarted anything, so
    // its logs explain nothing about a restored Server that never answered —
    // and that was all a failed rollback used to report.
    const error = await failedProbe('rollback-old');
    expect(error).toMatchObject({
      message: expect.stringMatching(/readiness probe \(rollback-old\) failed/),
      diagnostics: expect.stringContaining('Rollback Server logs:\nretained server'),
    });
    expect((error as { diagnostics: string }).diagnostics).not.toContain('candidate server');
  });

  it('keeps showing the candidate when a forward probe fails', async () => {
    const error = await failedProbe('ready');
    expect(error).toMatchObject({
      diagnostics: expect.stringContaining('Candidate Server logs:\ncandidate server'),
    });
    expect((error as { diagnostics: string }).diagnostics).not.toContain('retained server');
  });
});

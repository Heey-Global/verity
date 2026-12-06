// Runs inside the installed Updater in the managed installer acceptance test.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createDockerClient } from '/app/packages/server/dist/docker.js';
import {
  MANAGED_DEPLOYMENT_ROOT as managedRoot,
  readManagedDeployment,
} from '/app/packages/server/dist/self-update/managed-deployment.js';
import { dockerUpdatePreparation } from '/app/packages/server/dist/self-update/docker-update-preparation.js';
import { resumeUpdatePreparation } from '/app/packages/server/dist/self-update/update-preparation.js';
import { createUpdateRunner } from '/app/packages/server/dist/self-update/update-runner.js';
import {
  archiveUpdateJournal,
  beginUpdate,
  readHighestGeneration,
  readUpdateJournal,
  withUpdateJournalLease,
} from '/app/packages/server/dist/self-update/update-journal.js';

const [targetDigest, daemonId] = process.argv.slice(2);
assert.match(targetDigest, /^ghcr\.io\/heey-global\/verity\/verity-server@sha256:[a-f0-9]{64}$/u);
assert.ok(daemonId);
const docker = createDockerClient({ baseUrl: 'unix:///var/run/docker.sock' });
const info = execFileSync(
  'docker',
  ['--host', 'unix:///var/run/docker.sock', 'info', '--format', '{{.ID}}'],
  { encoding: 'utf8' },
).trim();
assert.equal(info, daemonId, 'the Updater must use the authorized disposable daemon');
const deployment = await readManagedDeployment(managedRoot);
assert.ok(deployment.managed, 'the installer did not seal the deployment');
assert.notEqual(deployment.spec.image, targetDigest, 'the update must change the digest');
await withUpdateJournalLease(managedRoot, async () => {
  // A previous installer-triggered operation can have a terminal journal.
  if ((await readUpdateJournal(managedRoot)) !== null) await archiveUpdateJournal(managedRoot);
  await beginUpdate({
    root: managedRoot,
    deploymentId: deployment.spec.deploymentId,
    idempotencyKey: 'managed-install-repair-smoke',
    currentGeneration: await readHighestGeneration(managedRoot),
    previousDigest: deployment.spec.image,
    targetDigest,
  });
});

const verifyImage = async (journal) => {
  // The PR image is unpublished. The guarded DinD registry minted this digest.
  assert.equal(journal.targetDigest, targetDigest);
};
const prepared = await resumeUpdatePreparation(
  managedRoot,
  await dockerUpdatePreparation({
    docker,
    managedRoot,
    verifyImage,
    // These daemons lack systemd. The shipped installer already populated the
    // host paths and both digests carry the same host and companion payloads.
    provisionProjectEgressHost: async () => false,
    provisionBackupHost: async () => {},
  }),
);
assert.equal(prepared.phase, 'standby', 'target did not reach standby');
await createUpdateRunner({
  docker,
  managedRoot,
  verifyImage,
  // Keep the installed Updater (and this exec session) alive. The existing
  // self-update live smoke covers actual companion replacement separately.
  reconcileCompanions: async () => {},
  cutover: { observeMs: 3000 },
}).run();
const completed = await readUpdateJournal(managedRoot);
assert.equal(completed?.phase, 'completed', 'the real Server cutover did not complete');
assert.equal(completed.targetDigest, targetDigest);

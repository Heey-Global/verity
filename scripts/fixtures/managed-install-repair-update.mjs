// Runs inside the installed Updater in the managed installer acceptance test.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import process from 'node:process';

// The runtime modules live inside the candidate image; lint resolves their
// types against the corresponding source modules in the checkout.
const server = '/app/packages/server/dist';
/** @param {string} modulePath @returns {Promise<unknown>} */
function importInstalledModule(modulePath) {
  return import(`${server}/${modulePath}`);
}
const { createDockerClient } = /** @type {typeof import('../../packages/server/src/docker.js')} */ (
  await importInstalledModule('docker.js')
);
const { MANAGED_DEPLOYMENT_ROOT: managedRoot, readManagedDeployment } =
  /** @type {typeof import('../../packages/server/src/self-update/managed-deployment.js')} */ (
    await importInstalledModule('self-update/managed-deployment.js')
  );
const { dockerUpdatePreparation } =
  /** @type {typeof import('../../packages/server/src/self-update/docker-update-preparation.js')} */ (
    await importInstalledModule('self-update/docker-update-preparation.js')
  );
const { resumeUpdatePreparation } =
  /** @type {typeof import('../../packages/server/src/self-update/update-preparation.js')} */ (
    await importInstalledModule('self-update/update-preparation.js')
  );
const { createUpdateRunner } =
  /** @type {typeof import('../../packages/server/src/self-update/update-runner.js')} */ (
    await importInstalledModule('self-update/update-runner.js')
  );
const {
  archiveUpdateJournal,
  beginUpdate,
  readHighestGeneration,
  readUpdateJournal,
  withUpdateJournalLease,
} = /** @type {typeof import('../../packages/server/src/self-update/update-journal.js')} */ (
  await importInstalledModule('self-update/update-journal.js')
);

const [targetDigest = '', daemonId = ''] = process.argv.slice(2);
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

/** @param {import('../../packages/server/src/self-update/update-journal.js').UpdateJournal} journal */
const verifyImage = (journal) => {
  // The PR image is unpublished. The guarded DinD registry minted this digest.
  assert.equal(journal.targetDigest, targetDigest);
  return Promise.resolve();
};
const prepared = await resumeUpdatePreparation(
  managedRoot,
  await dockerUpdatePreparation({
    docker,
    managedRoot,
    verifyImage,
    // These daemons lack systemd. The shipped installer already populated the
    // host paths and both digests carry the same host and companion payloads.
    provisionProjectEgressHost: () => Promise.resolve(false),
    provisionBackupHost: () => Promise.resolve(),
  }),
);
assert.equal(prepared.phase, 'standby', 'target did not reach standby');
await createUpdateRunner({
  docker,
  managedRoot,
  verifyImage,
  // Keep the installed Updater (and this exec session) alive. The existing
  // self-update live smoke covers actual companion replacement separately.
  reconcileCompanions: () => Promise.resolve(),
  cutover: { observeMs: 3000 },
}).run();
const completed = await readUpdateJournal(managedRoot);
assert.equal(completed?.phase, 'completed', 'the real Server cutover did not complete');
assert.equal(completed.targetDigest, targetDigest);

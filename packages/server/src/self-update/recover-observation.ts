import type { UpdateRunnerOptions } from './update-runner.js';
import {
  readUpdateJournal,
  replaceObservedCandidate,
  withUpdateJournalLease,
  type UpdateJournal,
} from './update-journal.js';
import { readManagedDeployment } from './managed-deployment.js';
import { generationOperationId } from './docker-update-preparation.js';
import { openActivationGate } from './activation-gate.js';
import {
  MANAGED_DEPLOYMENT_LABEL,
  MANAGED_ROLE_LABEL,
  reconcileManagedServer,
} from './managed-server-owner.js';

// Only recover after activation sealed the target and both recorded IDs are gone.
// Reconciliation also checks a replacement left by a crash before journal write.
export async function recoverObservation(options: UpdateRunnerOptions, expected: UpdateJournal) {
  const { managedRoot, docker } = options;
  const absent = async (id: string) => {
    try {
      await docker.inspectContainer(id);
      return false;
    } catch (error) {
      if ((error as { kind?: string })?.kind === 'container_not_found') return true;
      throw error;
    }
  };
  await withUpdateJournalLease(managedRoot, async () => {
    const journal = await readUpdateJournal(managedRoot);
    if (
      journal?.phase !== 'observing-candidate' ||
      journal.checksum !== expected.checksum ||
      !journal.candidate ||
      !journal.previousContainerId
    )
      throw new Error('Observation changed');
    const { containerId, containerName: name } = journal.candidate;
    if (!(await absent(containerId)) || !(await absent(journal.previousContainerId))) return;
    const deployment = await readManagedDeployment(managedRoot);
    const { generation, deploymentId, targetDigest } = journal;
    const operationId = generationOperationId(generation);
    if (
      !deployment.managed ||
      deployment.spec.image !== targetDigest ||
      deployment.spec.deploymentId !== deploymentId ||
      name !== 'verity-managed-server-g' + String(generation) ||
      !docker.listContainers
    )
      throw new Error('Unverified observation authority');
    const inventory = async () => {
      const items = await docker.listContainers!();
      const servers = items.filter(
        (item) =>
          item.names?.includes(name) ||
          (item.labels?.[MANAGED_DEPLOYMENT_LABEL] === deploymentId &&
            item.labels[MANAGED_ROLE_LABEL] === 'server'),
      );
      if (servers.length > 1 || (servers.length === 1 && !servers[0]?.names?.includes(name)))
        throw new Error('Ambiguous observation recovery');
      return servers[0]?.id;
    };
    const verify = async (id: string) => {
      const live = await docker.inspectContainer(id);
      if (
        live.id !== id ||
        live.image !== targetDigest ||
        live.labels?.[MANAGED_DEPLOYMENT_LABEL] !== deploymentId ||
        live.labels[MANAGED_ROLE_LABEL] !== 'server' ||
        live.labels['verity.generation'] !== String(generation) ||
        live.labels['verity.update-id'] !== operationId ||
        !live.env?.includes('VERITY_UPDATE_ID=' + operationId)
      )
        throw new Error('Unverified replacement Server');
      return live;
    };
    const existing = await inventory();
    if (existing) await verify(existing);
    await (options.cutover?.activate ?? openActivationGate)(operationId, deployment.spec.user.gid);
    const result = await reconcileManagedServer({
      managedRoot,
      docker,
      identity: { name, generation, operationId },
      ...(options.environment === undefined ? {} : { environment: options.environment }),
      ...(options.readFile === undefined ? {} : { readFile: options.readFile }),
    });
    if (
      (await inventory()) !== result.containerId ||
      !(await verify(result.containerId)).running ||
      result.drift?.length ||
      !(await absent(containerId)) ||
      !(await absent(journal.previousContainerId))
    )
      throw new Error('Replacement Server changed during recovery');
    await replaceObservedCandidate(managedRoot, journal, result.containerId);
  });
}

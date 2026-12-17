import type { UpdateRunnerOptions } from './update-runner.js';
import {
  readUpdateJournal,
  replaceRecoveredServer,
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

import {
  MANAGED_GATEWAY_CONTROL_SOCKET,
  readManagedGatewayStatus,
  enterManagedGatewayMaintenance,
} from './managed-gateway-control.js';

// Only fence traffic addressed to the Server about to be recovered.
export async function fenceRecovery(options: UpdateRunnerOptions, host: string) {
  const gateway = options.cutover?.gateway;
  const socket = options.cutover?.gatewayControlSocket ?? MANAGED_GATEWAY_CONTROL_SOCKET;
  const status = gateway ? await gateway.status() : await readManagedGatewayStatus(socket);
  if (status.backend.host !== host || status.maintenance) return;
  if (gateway) await gateway.enterMaintenance();
  else await enterManagedGatewayMaintenance(socket);
}
export function canRecoverCandidate(
  phase: UpdateJournal['phase'],
): phase is
  | 'quiescing-old'
  | 'handing-off-key'
  | 'activating-candidate'
  | 'checking-candidate'
  | 'draining-gateway'
  | 'switching-gateway'
  | 'observing-candidate' {
  return [
    'quiescing-old',
    'handing-off-key',
    'activating-candidate',
    'checking-candidate',
    'draining-gateway',
    'switching-gateway',
    'observing-candidate',
  ].includes(phase);
}
// Recover only when rollback is unavailable. Before activation the standby stays gated.
// Reconciliation also checks a replacement left by a crash before journal write.
export async function recoverObservation(
  options: UpdateRunnerOptions,
  expected: UpdateJournal,
  ensureStandby: (current: UpdateJournal) => Promise<NonNullable<UpdateJournal['candidate']>>,
) {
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
      !journal ||
      !canRecoverCandidate(journal.phase) ||
      journal.checksum !== expected.checksum ||
      !journal.candidate ||
      !journal.previousContainerId
    )
      throw new Error('Observation changed');
    const { containerId, containerName: name } = journal.candidate;
    const previous = journal.previousContainerId;
    const unavailable = async () => {
      if (await absent(previous)) return true;
      const old = await docker.inspectContainer(previous);
      return (
        old.id === previous &&
        !old.running &&
        old.status === 'dead' &&
        old.image === journal.previousDigest &&
        old.labels?.[MANAGED_DEPLOYMENT_LABEL] === journal.deploymentId &&
        old.labels[MANAGED_ROLE_LABEL] === 'server'
      );
    };
    if (!(await unavailable())) return;
    let lost = await absent(containerId);

    const deployment = await readManagedDeployment(managedRoot);
    const { generation, deploymentId, targetDigest } = journal;
    const gated =
      journal.phase === 'quiescing-old' ||
      journal.phase === 'handing-off-key' ||
      (journal.phase === 'activating-candidate' &&
        deployment.managed &&
        deployment.spec.image === journal.previousDigest);
    const operationId = generationOperationId(generation);
    if (
      !deployment.managed ||
      deployment.spec.image !== (gated ? journal.previousDigest : targetDigest) ||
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
      const selected = servers.filter((item) => item.names?.includes(name));
      if (selected.length > 1) throw new Error('Ambiguous observation recovery');
      for (const item of servers) {
        if (item === selected[0]) continue;
        const old = await docker.inspectContainer(item.id);
        const label = old.labels?.['verity.generation'];
        const older =
          label === undefined
            ? item.names?.[0] === 'verity-managed-server'
            : /^[1-9][0-9]*$/u.test(label) &&
              Number(label) < generation &&
              item.names?.[0] === 'verity-managed-server-g' + label;
        if (
          !older ||
          item.names?.length !== 1 ||
          old.id !== item.id ||
          old.running ||
          !['dead', 'exited', 'created'].includes(old.status ?? '') ||
          old.labels?.[MANAGED_DEPLOYMENT_LABEL] !== deploymentId ||
          old.labels[MANAGED_ROLE_LABEL] !== 'server'
        )
          throw new Error('Ambiguous observation recovery');
      }
      return selected[0]?.id;
    };
    const verify = async (id: string) => {
      const live = await docker.inspectContainer(id);
      if (
        live.id !== id ||
        live.image !== targetDigest ||
        live.labels?.[MANAGED_DEPLOYMENT_LABEL] !== deploymentId ||
        live.labels[MANAGED_ROLE_LABEL] !== 'server' ||
        live.labels['verity.generation'] !== String(generation) ||
        // A previously adopted replacement retains its generation operation label.
        (live.labels['verity.update-id'] !== operationId &&
          ((!gated && id !== containerId) ||
            live.labels['verity.update-id'] !== journal.updateId)) ||
        !live.env?.includes('VERITY_UPDATE_ID=' + operationId)
      )
        throw new Error('Unverified replacement Server');
      return live;
    };
    const existing = await inventory();
    if (!lost && existing !== containerId) throw new Error('Candidate identity changed');
    if (existing) {
      const current = await verify(existing);
      if (current.status === 'dead' && !current.running) {
        if (!docker.removeStoppedContainer) throw new Error('Safe removal unavailable');
        await docker.removeStoppedContainer(existing);
        if (!(await absent(existing))) throw new Error('Dead candidate remains');
        lost = true;
      }
    }
    if (lost || !(await verify(containerId)).running) await fenceRecovery(options, name);
    if (gated) {
      if (!lost) return;
      const replacement = await ensureStandby(journal);
      if (
        replacement.containerName !== name ||
        (await inventory()) !== replacement.containerId ||
        !(await verify(replacement.containerId)).running ||
        !(await absent(containerId)) ||
        !(await unavailable())
      )
        throw new Error('Unverified standby replacement');
      await replaceRecoveredServer(managedRoot, journal, replacement.containerId, journal.phase);
      return;
    }
    const activate = () =>
      (options.cutover?.activate ?? openActivationGate)(operationId, deployment.spec.user.gid);
    if (!lost) {
      if (!(await verify(containerId)).running) await docker.startContainer(containerId);
      if (!(await verify(containerId)).running) throw new Error('Candidate failed to restart');
      if (journal.phase !== 'activating-candidate') await activate();
      return;
    }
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
      (result.containerId !== containerId && !(await absent(containerId))) ||
      !(await unavailable())
    )
      throw new Error('Replacement Server changed during recovery');
    if (journal.phase !== 'activating-candidate') await activate();
    if (result.containerId !== containerId)
      await replaceRecoveredServer(managedRoot, journal, result.containerId, journal.phase);
  });
}

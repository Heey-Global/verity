import { setTimeout as delay } from 'node:timers/promises';
import { generationOperationId } from './docker-update-preparation.js';
import type { StandbyExchange } from './standby-directive.js';
import type { DockerClient } from '../docker.js';
import { readManagedDeployment } from './managed-deployment.js';
import { MANAGED_DEPLOYMENT_LABEL, MANAGED_ROLE_LABEL } from './managed-server-owner.js';
import {
  MANAGED_GATEWAY_CONTROL_SOCKET,
  readManagedGatewayStatus,
} from './managed-gateway-control.js';
import { archiveRetiredServerLogs } from './retired-server-logs.js';
import {
  setRetirementPending,
  readUpdateJournal,
  withUpdateJournalLease,
  type UpdateJournal,
} from './update-journal.js';

type Engine = Pick<
  DockerClient,
  | 'setContainerRestartPolicy'
  | 'listContainers'
  | 'inspectContainer'
  | 'containerLogs'
  | 'removeStoppedContainer'
  | 'removeContainer'
>;
type Gateway = () => Promise<{ maintenance: boolean; backend: { host: string } }>;
const serverName = /^verity-managed-server(?:-g([1-9][0-9]{0,9}))?$/u;

// Standby replies identify an operation, not a container. A second outgoing
// follower would make an acknowledgement ambiguous.
export async function assertSinglePredecessor(
  docker: Engine,
  deploymentId: string,
  previous: string,
  candidate: string,
) {
  if (!docker.listContainers) throw new Error('Server inventory unavailable');
  for (const item of await docker.listContainers()) {
    if (
      item.id === previous ||
      item.id === candidate ||
      item.labels?.[MANAGED_DEPLOYMENT_LABEL] !== deploymentId ||
      item.labels[MANAGED_ROLE_LABEL] !== 'server'
    )
      continue;
    const inspect = await docker.inspectContainer(item.id);
    if (inspect.running || !['exited', 'dead', 'created'].includes(inspect.status ?? ''))
      throw new Error('Multiple possible standby responders');
  }
}

export async function refreshRetirementFence(root: string, docker: Engine, journal: UpdateJournal) {
  if (!journal.previousContainerId) return;
  const inventory = await docker.listContainers?.().catch(() => undefined);
  await setRetirementPending(
    root,
    journal.generation,
    !inventory || inventory.some((c) => c.id === journal.previousContainerId),
  );
}

export async function recoverRetirement(
  root: string,
  docker: Engine,
  status: Gateway = () => readManagedGatewayStatus(MANAGED_GATEWAY_CONTROL_SOCKET),
  standby?: StandbyExchange,
) {
  await withUpdateJournalLease(root, async () => {
    const journal = await readUpdateJournal(root);
    // The lease excludes active reconciliation. A stalled companion pass
    // must not strand the predecessor or block superseding the operation.
    if (journal?.phase !== 'completed' && journal?.phase !== 'reconciling-companions') return;

    await refreshRetirementFence(root, docker, journal);
    await retireServers(root, docker, journal, status, console.warn, standby);
    await refreshRetirementFence(root, docker, journal);
  });
}

// Caller holds the update lease. After a restart a fresh acknowledgement is
// required before a still-running predecessor can be retired.
export async function retireServers(
  root: string,
  docker: Engine,
  journal: UpdateJournal,
  status: Gateway,
  log: (message: string) => void,
  standby?: StandbyExchange,
) {
  const active = journal.candidate;
  if (
    !active ||
    !journal.deploymentId ||
    !docker.listContainers ||
    !docker.removeStoppedContainer ||
    active.containerName !== 'verity-managed-server-g' + String(journal.generation)
  )
    return;
  const owns = (labels?: Record<string, string>) =>
    labels?.[MANAGED_DEPLOYMENT_LABEL] === journal.deploymentId &&
    labels[MANAGED_ROLE_LABEL] === 'server';
  const previous = journal.previousContainerId;
  const inventory = await docker.listContainers();
  // The owner can rebuild a stopped generation from the sealed spec. Pin
  // its new ID for both verification passes, never follow a rename mid-sweep.
  const selected = inventory.filter((item) => item.names?.includes(active.containerName));
  const liveId = selected[0]?.id;
  if (selected.length !== 1 || !liveId) return;
  const rebuilt = liveId !== active.containerId;
  if (
    rebuilt &&
    (journal.phase === 'committed' || inventory.some((item) => item.id === active.containerId))
  )
    return;
  // Reserve the newest slot before allowing leftovers to fill empty slots.
  inventory.sort(
    (a, b) =>
      Number(b.id === previous) - Number(a.id === previous) ||
      Number(b.labels?.['verity.generation'] ?? 0) - Number(a.labels?.['verity.generation'] ?? 0),
  );
  for (const item of inventory) {
    const name = item.names?.[0];
    const match = name && serverName.exec(name);
    if (
      !match ||
      item.names?.length !== 1 ||
      !owns(item.labels) ||
      item.id === liveId ||
      // A replacement created during or after this operation could be a
      // repair, even if it subsequently exited under an older name.
      (item.id !== previous &&
        !(
          item.created !== undefined &&
          item.created > 0 &&
          item.created < Math.floor(Date.parse(journal.createdAt) / 1000)
        )) ||
      Number(match[1] ?? 0) >= journal.generation
    )
      continue;
    let confirmedStart: string | undefined;
    const verify = async () => {
      const current = await readUpdateJournal(root);
      if (
        current?.checksum !== journal.checksum ||
        !['completed', 'committed', 'reconciling-companions'].includes(current.phase)
      )
        return;
      const authority = await readManagedDeployment(root);
      if (
        !authority.managed ||
        authority.spec.deploymentId !== journal.deploymentId ||
        authority.spec.image !== journal.targetDigest
      )
        return;
      const gateway = await status();
      if (gateway.maintenance || gateway.backend.host !== active.containerName) return;
      const names = await docker.listContainers!();
      if (
        !names.some((c) => c.id === liveId && c.names?.includes(active.containerName)) ||
        !names.some((c) => c.id === item.id && c.names?.includes(name))
      )
        return;
      const live = await docker.inspectContainer(liveId);
      if (
        live.id !== liveId ||
        (rebuilt &&
          (live.labels?.['verity.update-id'] !== generationOperationId(journal.generation) ||
            !live.env?.includes(
              'VERITY_UPDATE_ID=' + generationOperationId(journal.generation),
            ))) ||
        !live.running ||
        live.status !== 'running' ||
        live.image !== journal.targetDigest ||
        !owns(live.labels) ||
        live.labels?.['verity.generation'] !== String(journal.generation)
      )
        return;
      const old = await docker.inspectContainer(item.id);
      if (
        (item.id === previous && old.image !== journal.previousDigest) ||
        old.id !== item.id ||
        !owns(old.labels) ||
        old.labels?.['verity.generation'] !== match[1]
      )
        return;
      if (
        !old.running &&
        (old.status === 'exited' ||
          old.status === 'dead' ||
          (item.id === previous && old.status === 'created'))
      )
        return 'stopped';
      if (
        item.id === previous &&
        old.running &&
        old.status === 'running' &&
        standby &&
        old.startedAt
      ) {
        await assertSinglePredecessor(docker, journal.deploymentId, previous, liveId);
        // Older updaters could commit without disabling predecessor restarts.
        // Leave the running process untouched until it confirms standby.
        if (old.restartPolicy !== 'no' && docker.setContainerRestartPolicy) {
          await docker.setContainerRestartPolicy(previous, { name: 'no', maximumRetryCount: 0 });
          if ((await docker.inspectContainer(previous)).restartPolicy !== 'no') return;
        }
        const operation = generationOperationId(journal.generation);
        if (confirmedStart === undefined) {
          // An earlier answer might belong to a responder which has since
          // disappeared. Require another poll after proving uniqueness.
          if (standby.acknowledged(operation) !== 'quiesced') {
            if (!old.env?.includes('VERITY_EARLY_STANDBY=1'))
              log(
                'Server retirement pending: legacy predecessor has not confirmed standby. Verify the active Server before retiring the predecessor.',
              );
            return;
          }
          standby.discard();
          standby.request(operation, 'quiesced');
          for (let n = 0; n < 10 && standby.acknowledged(operation) !== 'quiesced'; n++)
            await delay(100);
          confirmedStart = old.startedAt;
        }
        if (confirmedStart !== old.startedAt) return;
        const at = standby.acknowledgedAt?.(operation);
        if (
          standby.acknowledged(operation) === 'quiesced' &&
          at !== undefined &&
          Date.parse(old.startedAt) < at &&
          at <= Date.now() &&
          Date.now() - at < 15000
        )
          return 'quiesced';
      }
      return;
    };
    try {
      const mode = await verify();
      if (!mode) continue;
      await archiveRetiredServerLogs({
        managedRoot: root,
        docker,
        containerId: item.id,
        containerName: name,
        leftover: item.id !== previous,
        log,
      });
      if ((await verify()) !== mode) continue;
      if (mode === 'quiesced') await docker.removeContainer(item.id, { preserveVolumes: true });
      else await docker.removeStoppedContainer(item.id);
    } catch {
      log('Could not retire Server ' + name);
    }
  }
}

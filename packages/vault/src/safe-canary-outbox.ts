import { mkdir, opendir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  canonicalJson,
  safeQueuedCanaryIncidentSchema as queuedCanarySchema,
  sha256HexSchema,
  type SafeCanaryIncident,
} from '@verity/secret-contracts';
import { z } from 'zod';

import {
  SafeApprovalStateDamagedError,
  SafeApprovalRefusedError,
  syncDirectory,
  writeStateFile,
} from './safe-approval-devices.js';

const PAGE_SIZE = 64;
const MAX_RECOVERY_WRITES = 8;
const MAX_PENDING_ALERT_FILES = 1024;
const MAX_CHECKPOINTS_PER_ALERT = 1024;
const checkpointSchema = z.array(sha256HexSchema).max(MAX_CHECKPOINTS_PER_ALERT);
type QueuedIncident = z.infer<typeof queuedCanarySchema>;

function outboxPath(statePath: string): string {
  return `${statePath}.canary-alerts`;
}

function incidentPath(outbox: string, cursor: number): string {
  return join(outbox, `${cursor}.json`);
}

/** Publishes the incident files after the Safe has committed the stop. */
export async function publishCanaryAlerts(
  statePath: string,
  previous: number,
  alerts: SafeCanaryIncident[],
  olderPending: readonly number[] = [],
) {
  const outbox = outboxPath(statePath);
  await mkdir(outbox, { recursive: true, mode: 0o700 });
  await syncDirectory(dirname(outbox));
  const pending = new Set(
    (await readdir(outbox)).filter((name) => /^\d+\.(?:json|acknowledged)$/u.test(name)),
  );
  const available = MAX_PENDING_ALERT_FILES - pending.size;
  if (available < PAGE_SIZE && olderPending.some((cursor) => !pending.has(`${cursor}.json`))) {
    throw new SafeApprovalRefusedError('busy');
  }
  for (const [index, alert] of alerts.entries()) {
    const cursor = previous + index + 1;
    const filename = `${cursor}.json`;
    if (!pending.has(filename) && pending.size >= MAX_PENDING_ALERT_FILES) {
      throw new SafeApprovalRefusedError('busy');
    }
    await writeStateFile(
      incidentPath(outbox, cursor),
      JSON.stringify({ ...alert, cursor }),
      syncDirectory,
    );
    pending.add(filename);
  }
}

async function readIncident(outbox: string, cursor: number) {
  let text: string;
  try {
    text = await readFile(incidentPath(outbox, cursor), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const parsed = queuedCanarySchema.safeParse(JSON.parse(text));
  if (!parsed.success || parsed.data.cursor !== cursor) throw new SafeApprovalStateDamagedError();
  return parsed.data;
}

export async function restoreCanaryAlerts(
  statePath: string,
  state: { total: number; recent: SafeCanaryIncident[]; pending: QueuedIncident[] },
): Promise<QueuedIncident[]> {
  const outbox = outboxPath(statePath);
  const pending = new Map(state.pending.map((incident) => [incident.cursor, incident]));
  const files = new Set(
    await readdir(outbox).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }),
  );
  const sorted = [...pending.entries()].sort(([a], [b]) => a - b);
  const published = sorted.filter(([cursor]) => files.has(`${cursor}.json`)).slice(0, PAGE_SIZE);
  const missing = sorted.filter(([cursor]) => !files.has(`${cursor}.json`)).slice(0, PAGE_SIZE);
  const batch = [...published, ...missing];
  const audit = new Map(
    state.recent.map((incident, index) => {
      const cursor = state.total - state.recent.length + index + 1;
      return [cursor, { ...incident, cursor }] as const;
    }),
  );
  for (const [cursor, expected] of batch) audit.set(cursor, expected);
  const selected = new Set(batch.map(([cursor]) => cursor));
  const alreadyPublished: number[] = [];
  let repairs = 0;
  for (const [cursor, expected] of [...audit].sort(([first], [second]) => first - second)) {
    const wasPending = pending.has(cursor);
    if (wasPending && !selected.has(cursor)) continue;
    try {
      const existing = await readIncident(outbox, cursor).catch((error: unknown) => {
        if (error instanceof SafeApprovalStateDamagedError || error instanceof SyntaxError)
          return null;
        throw error;
      });
      if (!wasPending && existing === undefined) continue;
      if (
        existing === undefined ||
        existing === null ||
        canonicalJson(existing) !== canonicalJson(expected)
      ) {
        if (repairs >= MAX_RECOVERY_WRITES) continue;
        repairs += 1;
        if (existing !== undefined) await rm(join(outbox, `${cursor}.devices`), { force: true });
        await publishCanaryAlerts(statePath, cursor - 1, [expected]);
        pending.delete(cursor);
      } else if (wasPending) {
        alreadyPublished.push(cursor);
      }
    } catch {
      // The next poll can retry. Stop commits can enter the queue between batches.
    }
  }
  if (alreadyPublished.length > 0) {
    try {
      // A publication can rename these files before reporting a directory sync failure.
      await syncDirectory(outbox);
      await syncDirectory(dirname(outbox));
      for (const cursor of alreadyPublished) pending.delete(cursor);
    } catch {
      // Keep the recovery records until the directory entries are durable.
    }
  }
  return [...pending.values()];
}

export async function listCanaryAlerts(
  statePath: string,
  after: number,
  through: number,
  unstaged: ReadonlySet<number>,
  recentFloor: number,
  expectedAlerts: ReadonlyMap<number, QueuedIncident>,
) {
  const outbox = outboxPath(statePath);
  let directory;
  try {
    directory = await opendir(outbox);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { incidents: [] };
    throw error;
  }
  const cursors: number[] = [];
  const acknowledged: number[] = [];
  for await (const entry of directory) {
    if (!entry.isFile()) continue;
    if (/^\d+\.acknowledged$/u.test(entry.name) && acknowledged.length < PAGE_SIZE) {
      const cursor = Number(entry.name.split('.')[0]);
      if (Number.isSafeInteger(cursor) && cursor > 0 && cursor <= through)
        acknowledged.push(cursor);
    }
    if (!/^\d+\.json$/u.test(entry.name)) continue;
    const cursor = Number(entry.name.slice(0, -5));
    if (
      cursor <= after ||
      cursor > through ||
      !Number.isSafeInteger(cursor) ||
      unstaged.has(cursor)
    )
      continue;
    const latest = cursors.at(-1);
    if (cursors.length === PAGE_SIZE && latest !== undefined && cursor > latest) continue;
    cursors.push(cursor);
    cursors.sort((first, second) => first - second);
    if (cursors.length > PAGE_SIZE) cursors.pop();
  }
  for (const cursor of acknowledged) {
    await cleanAcknowledged(outbox, cursor).catch(() => {
      console.warn('verity-agent-gateway: could not clean up acknowledged canary alert', cursor);
    });
  }
  const incidents = [];
  for (const cursor of cursors) {
    try {
      const incident = await readIncident(outbox, cursor);
      if (incident === undefined) continue;
      const expected = expectedAlerts.get(cursor);
      if (expected !== undefined && canonicalJson(incident) !== canonicalJson(expected)) continue;
      incidents.push(incident);
    } catch (error) {
      console.warn('verity-agent-gateway: could not read Secret Safe canary alert', cursor);
      if (
        cursor < recentFloor &&
        (error instanceof SyntaxError || error instanceof SafeApprovalStateDamagedError)
      ) {
        await quarantineCanaryAlert(outbox, cursor).catch(() => {
          console.warn('verity-agent-gateway: could not quarantine damaged canary alert', cursor);
        });
      }
    }
  }
  return { incidents, nextAfter: cursors.at(-1) };
}

async function quarantineCanaryAlert(outbox: string, cursor: number): Promise<void> {
  // Retain one damaged sample for diagnosis without letting it occupy a queue slot.
  await rename(incidentPath(outbox, cursor), join(outbox, 'last-damaged-alert'));
  await cleanAcknowledged(outbox, cursor);
}

function acknowledgedPath(outbox: string, cursor: number): string {
  return join(outbox, `${cursor}.acknowledged`);
}

async function cleanAcknowledged(outbox: string, cursor: number): Promise<void> {
  await syncDirectory(outbox);
  await rm(join(outbox, `${cursor}.devices`), { recursive: true, force: true });
  await rm(acknowledgedPath(outbox, cursor), { force: true });
  await syncDirectory(outbox);
}

type IncidentKey = Pick<z.infer<typeof queuedCanarySchema>, 'cursor' | 'projectId' | 'sequence'>;
type DeliveryRequest = IncidentKey &
  (
    | { action: 'delivery-status'; devices: string[] }
    | { action: 'delivered'; device: string }
    | { action: 'acknowledge' }
  );

export async function updateCanaryDelivery(
  statePath: string,
  total: number,
  request: DeliveryRequest,
) {
  const outbox = outboxPath(statePath);
  const { cursor, projectId, sequence } = request;
  const incident = cursor > total ? undefined : await readIncident(outbox, cursor);
  const matches = incident?.projectId === projectId && incident.sequence === sequence;
  const checkpoints = join(outbox, `${cursor}.devices`);
  if (!matches) {
    if (request.action === 'delivery-status') return { delivered: [] };
    return request.action === 'delivered' ? { checkpointed: false } : {};
  }
  if (request.action === 'acknowledge') {
    await rename(incidentPath(outbox, cursor), acknowledgedPath(outbox, cursor));
    await cleanAcknowledged(outbox, cursor);
    return {};
  }
  const recorded = await readCheckpoints(checkpoints);
  if (request.action === 'delivery-status') {
    return { delivered: request.devices.filter((device) => recorded.includes(device)) };
  }
  if (recorded.includes(request.device)) return { checkpointed: true };
  if (recorded.length >= MAX_CHECKPOINTS_PER_ALERT) return { checkpointed: false };
  await writeStateFile(checkpoints, JSON.stringify([...recorded, request.device]), syncDirectory);
  return { checkpointed: true };
}

async function readCheckpoints(path: string): Promise<string[]> {
  try {
    return checkpointSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      console.warn('verity-agent-gateway: rebuilding damaged canary delivery checkpoints');
      return [];
    }
    throw error;
  }
}

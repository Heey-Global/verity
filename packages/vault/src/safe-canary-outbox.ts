import { mkdir, opendir, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  canonicalJson,
  safeCanaryIncidentSchema,
  type SafeCanaryIncident,
} from '@verity/secret-contracts';
import { z } from 'zod';

import {
  SafeApprovalStateDamagedError,
  syncDirectory,
  writeStateFile,
} from './safe-approval-devices.js';

const PAGE_SIZE = 64;
export const canaryCursorSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const queuedCanarySchema = safeCanaryIncidentSchema.extend({
  cursor: canaryCursorSchema.positive(),
});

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
) {
  const outbox = outboxPath(statePath);
  await mkdir(outbox, { recursive: true, mode: 0o700 });
  await syncDirectory(dirname(outbox));
  for (const [index, alert] of alerts.entries()) {
    const cursor = previous + index + 1;
    await writeStateFile(
      incidentPath(outbox, cursor),
      JSON.stringify({ ...alert, cursor }),
      syncDirectory,
    );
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
  state: { total: number; recent: SafeCanaryIncident[]; unstaged: number[] },
): Promise<number[]> {
  const outbox = outboxPath(statePath);
  const remaining = [];
  for (const cursor of state.unstaged) {
    const incident = state.recent[cursor - (state.total - state.recent.length) - 1];
    if (incident === undefined) continue;
    try {
      const expected = { ...incident, cursor };
      const existing = await readIncident(outbox, cursor).catch((error: unknown) => {
        if (error instanceof SafeApprovalStateDamagedError || error instanceof SyntaxError)
          return undefined;
        throw error;
      });
      if (existing === undefined || canonicalJson(existing) !== canonicalJson(expected)) {
        await publishCanaryAlerts(statePath, cursor - 1, [incident]);
      } else {
        // A prior publication may have renamed the file before reporting a sync failure.
        await syncDirectory(outbox);
        await syncDirectory(dirname(outbox));
      }
    } catch {
      remaining.push(cursor);
    }
  }
  return remaining;
}

export async function listCanaryAlerts(
  statePath: string,
  after: number,
  through: number,
  unstaged: ReadonlySet<number>,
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
      if (incident !== undefined) incidents.push(incident);
    } catch {
      console.warn('verity-agent-gateway: could not read Secret Safe canary alert', cursor);
    }
  }
  return { incidents, nextAfter: cursors.at(-1) };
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
  if (request.action === 'delivery-status') {
    const delivered: string[] = [];
    if (!matches) return { delivered };
    for (const device of request.devices) {
      try {
        if ((await stat(join(checkpoints, device))).isFile()) delivered.push(device);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return { delivered };
  }
  if (!matches) return {};
  if (request.action === 'acknowledge') {
    await rename(incidentPath(outbox, cursor), acknowledgedPath(outbox, cursor));
    await cleanAcknowledged(outbox, cursor);
  } else {
    await mkdir(checkpoints, { recursive: true, mode: 0o700 });
    await syncDirectory(outbox);
    await writeStateFile(join(checkpoints, request.device), '', syncDirectory);
  }
  return {};
}

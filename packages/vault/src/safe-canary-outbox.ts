import { mkdir, opendir, readFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  safeCanaryIncidentSchema,
  sha256HexSchema,
  type SafeCanaryIncident,
} from '@verity/secret-contracts';
import { z } from 'zod';

import {
  SafeApprovalStateDamagedError,
  syncDirectory,
  writeStateFile,
} from './safe-approval-devices.js';

const PAGE_SIZE = 64;
const MAX_CHECKPOINTS = 8192;
export const canaryCursorSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const queuedCanarySchema = safeCanaryIncidentSchema.extend({
  cursor: canaryCursorSchema.positive(),
});
const storedIncidentSchema = queuedCanarySchema.extend({
  delivered: z.array(sha256HexSchema).max(MAX_CHECKPOINTS),
});

function outboxPath(statePath: string): string {
  return `${statePath}.canary-alerts`;
}

function incidentPath(outbox: string, cursor: number): string {
  return join(outbox, `${cursor}.json`);
}

/**
 * Stage alerts before publishing the registry transaction. Only cursors at or
 * below the registry's committed total are visible. A retry replaces any
 * uncommitted slots left by a crash, and the registry lock serializes writers.
 */
export async function stageCanaryAlerts(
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
      JSON.stringify({ ...alert, cursor, delivered: [] }),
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
  const parsed = storedIncidentSchema.safeParse(JSON.parse(text));
  if (!parsed.success || parsed.data.cursor !== cursor) throw new SafeApprovalStateDamagedError();
  return parsed.data;
}

export async function listCanaryAlerts(statePath: string, after: number, through: number) {
  const outbox = outboxPath(statePath);
  let directory;
  try {
    directory = await opendir(outbox);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const cursors: number[] = [];
  for await (const entry of directory) {
    if (!entry.isFile() || !/^\d+\.json$/u.test(entry.name)) continue;
    const cursor = Number(entry.name.slice(0, -5));
    if (cursor <= after || cursor > through || !Number.isSafeInteger(cursor)) continue;
    const latest = cursors.at(-1);
    if (cursors.length === PAGE_SIZE && latest !== undefined && cursor > latest) continue;
    cursors.push(cursor);
    cursors.sort((first, second) => first - second);
    if (cursors.length > PAGE_SIZE) cursors.pop();
  }
  const incidents = [];
  for (const cursor of cursors) {
    const incident = await readIncident(outbox, cursor);
    if (incident !== undefined) incidents.push(queuedCanarySchema.strip().parse(incident));
  }
  return incidents;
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
  if (request.action === 'delivery-status') {
    const delivered = new Set(matches ? incident.delivered : []);
    return { delivered: request.devices.filter((device) => delivered.has(device)) };
  }
  if (!matches) return {};
  const path = incidentPath(outbox, cursor);
  if (request.action === 'acknowledge') {
    await unlink(path);
    await syncDirectory(outbox);
  } else if (
    !incident.delivered.includes(request.device) &&
    incident.delivered.length < MAX_CHECKPOINTS
  ) {
    incident.delivered.push(request.device);
    await writeStateFile(path, JSON.stringify(incident));
  }
  return {};
}

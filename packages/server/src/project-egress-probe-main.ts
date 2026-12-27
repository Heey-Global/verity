/** One-shot check the Updater runs with exactly the candidate Server's user, groups and
 * read-only control mounts: can that Server authenticate to the host service, and is
 * the service ready to protect? Prints one fixed reason; it changes nothing. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createPostgresDb } from '@verity/store';
import { createProjectEgressHostClient } from './project-egress-host-client.js';
import {
  projectEgressAvailability,
  projectEgressStatusReader,
  type ProjectEgressHealthReason,
} from './project-egress-health.js';
import { ProjectEgressLifecycle } from './project-egress-lifecycle.js';

/** Reasons a controller restart or the new Server's first inventory sync still clears. */
const settling: readonly ProjectEgressHealthReason[] = [
  'socket_missing',
  'service_unreachable',
  'timeout',
  'host_not_ready',
  'controller_failed',
  'provisioning_in_progress',
  'mandatory_inventory_incomplete',
];

export async function probeProjectEgress(options: {
  socketPath: string;
  keyPath: string;
  timeoutMs: number;
  intervalMs?: number;
}): Promise<ProjectEgressHealthReason> {
  const command = createProjectEgressHostClient({
    socketPath: options.socketPath,
    token: () => readFileSync(options.keyPath, 'utf8').trim(),
  });
  const lifecycle = new ProjectEgressLifecycle(command, {});
  const status = projectEgressAvailability(
    () => lifecycle,
    projectEgressStatusReader(options.socketPath),
  );
  const deadline = performance.now() + options.timeoutMs;
  for (;;) {
    const { reason, relayOnly } = await status(true);
    if (relayOnly) return 'ready';
    if (!settling.includes(reason) || performance.now() >= deadline) return reason;
    await new Promise<void>((resolve) => setTimeout(resolve, options.intervalMs ?? 1000));
  }
}

/** The switch as the candidate will read it. An unreadable setting counts as on, so a
 * protected server never passes unverified. */
export async function protectionRequired(databaseUrl: string | undefined): Promise<boolean> {
  if (!databaseUrl) return true;
  const db = createPostgresDb(databaseUrl);
  try {
    const rows = await db.selectFrom('verity_settings').select('project_egress_enabled').execute();
    return rows.some((row) => row.project_egress_enabled === true);
  } catch {
    return true;
  } finally {
    await db.destroy().catch(() => undefined);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const timeoutMs = Number(process.argv[2]);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 300_000)
    throw new Error('Invalid network protection probe budget');
  // Only a switched-on server depends on the service. Otherwise ask once, for the log:
  // waiting would hold every update of a host whose protection nobody uses.
  const required = await protectionRequired(process.env.DATABASE_URL);
  const reason = await probeProjectEgress({
    socketPath: '/run/verity-egress/control.sock',
    keyPath: '/run/verity-egress-key/control.key',
    timeoutMs: required ? timeoutMs : 0,
  });
  console.log(JSON.stringify({ version: 1, reason, required }));
}

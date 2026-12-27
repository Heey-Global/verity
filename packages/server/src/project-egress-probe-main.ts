/** One-shot check the Updater runs with exactly the candidate Server's user, groups and
 * read-only control mounts: can that Server authenticate to the host service, and is
 * the service ready to protect? Prints one fixed reason; it changes nothing. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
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
    const { reason } = await status(true);
    if (!settling.includes(reason) || performance.now() >= deadline) return reason;
    await new Promise<void>((resolve) => setTimeout(resolve, options.intervalMs ?? 1000));
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const timeoutMs = Number(process.argv[2]);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 300_000)
    throw new Error('Invalid network protection probe budget');
  const reason = await probeProjectEgress({
    socketPath: '/run/verity-egress/control.sock',
    keyPath: '/run/verity-egress-key/control.key',
    timeoutMs,
  });
  console.log(JSON.stringify({ version: 1, reason }));
}

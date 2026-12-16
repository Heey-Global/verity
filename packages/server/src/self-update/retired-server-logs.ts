import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { boundedText, cleanupStatus, lastCleanup } from './cleanup-status.js';
import fs, { chmod, open, mkdir, readdir, rename, rm, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { sanitizeDiagnostic } from '../build-diagnostics.js';
import type { DockerClient } from '../docker.js';

/** Directory under the Updater-owned managed root that keeps retired Servers' logs. */
const RETIRED_SERVER_LOG_DIR = 'server-logs';
/** A retired generation's logs leave with its container; keep the last few. */
const TRUNCATED = '[earlier lines omitted]\n';
const KEEP = 2;
const WINDOW_MS = 24 * 60 * 60_000;
/** The Engine logs endpoint returns at most this many lines per read. */
const TAIL_LINES = 1000;
const NAME = /^verity-managed-server(?:-g[1-9][0-9]{0,9})?$/u;

/**
 * Copy a bounded, redacted tail of a Server container's logs next to the managed
 * deployment before the container is removed. Docker drops a container's logs
 * with the container, so without this the lines around a failed or just-finished
 * update are gone once the old generation is retired.
 *
 * Best effort by contract: it never throws, because keeping evidence must not
 * keep a stopped Server (and the repair-blocking second container) around.
 */
export async function archiveRetiredServerLogs(options: {
  readonly managedRoot: string;
  readonly docker: Pick<DockerClient, 'containerLogs'>;
  readonly containerId: string;
  readonly containerName: string;
  readonly leftover?: boolean;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
}): Promise<void> {
  const now = options.now ?? Date.now;

  try {
    if (!NAME.test(options.containerName) || options.docker.containerLogs === undefined) return;
    const until = now();
    const raw = await options.docker.containerLogs(options.containerId, TAIL_LINES, {
      since: new Date(until - WINDOW_MS).toISOString(),
      until: new Date(until).toISOString(),
    });
    // A long-stopped container has nothing in the window; an empty copy would only
    // displace real evidence from the retained set.
    if (raw.trim() === '') return;
    const dir = join(options.managedRoot, RETIRED_SERVER_LOG_DIR);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await withDirectory(dir, async (pinned) => {
      await chmod(pinned, 0o700);
      const target = join(pinned, options.containerName + '.log');
      // A retry can rediscover older leftovers after the predecessor was
      // already retired. They may fill an empty slot, never displace evidence.
      if (options.leftover) {
        const kept = await archiveFiles(pinned);
        if (kept.length >= KEEP || kept.some((file) => join(pinned, file.name) === target)) return;
      }
      const temporary = target + '.' + randomUUID() + '.tmp';
      const bytes = Buffer.from(sanitizeDiagnostic(raw));
      // Redaction may expand short credentials. Drop a partial leading line
      // rather than splitting a UTF-8 character or a redaction marker.
      const start =
        bytes.length > 65536
          ? bytes.indexOf(10, bytes.length - 65536 + TRUNCATED.length - 1) + 1
          : 0;
      const safe = bytes.length <= 65536 ? bytes : bytes.subarray(start || bytes.length);
      if (!safe.length) return;
      try {
        await fs.writeFile(
          temporary,
          start ? Buffer.concat([Buffer.from(TRUNCATED), safe]) : safe,
          { mode: 0o600, flag: 'wx' },
        );
        // Leftovers fill spare slots only, even when archived after bootstrap.
        if (options.leftover) await fs.utimes(temporary, 0, 0);
        await rename(temporary, target);
        await prune(pinned, target);
      } finally {
        await rm(temporary, { force: true });
      }
    });
  } catch {
    options.log?.('Could not archive retired Server logs');
  }
}

/** Keep the copy just written, then the newest others, so equal or stepped
 * timestamps can never evict the copy this retirement exists to keep. */
async function archiveFiles(dir: string) {
  const files = [];
  for (const name of await readdir(dir)) {
    if (!name.endsWith('.log') || !NAME.test(name.slice(0, -'.log'.length))) continue;

    const info = await lstat(join(dir, name));
    if (info.isFile() && info.nlink === 1)
      files.push({
        name,
        modified: info.mtimeMs,
        generation: Number(/-g(\d+)\.log$/u.exec(name)?.[1] ?? 0),
      });
  }
  return files;
}
async function prune(dir: string, written: string) {
  const files = (await archiveFiles(dir)).filter((file) => join(dir, file.name) !== written);
  files.sort((a, b) =>
    a.generation && b.generation ? b.generation - a.generation : b.modified - a.modified,
  );
  for (const file of files.slice(KEEP - 1)) await rm(join(dir, file.name), { force: true });
}

// Pin the directory as well as each file. A rename cannot redirect a read,
// chmod, or temporary write to a symlink outside the managed archive.
async function withDirectory<T>(path: string, run: (path: string) => Promise<T>) {
  const directory = await open(
    path,
    constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY,
  );
  try {
    return await run('/proc/self/fd/' + String(directory.fd));
  } finally {
    await directory.close();
  }
}

const level = z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'unknown']);
const category = z.enum([
  'ENOSPC',
  'ENOMEM',
  'EIO',
  'EACCES',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ECONNRESET',
  'EADDRINUSE',
  'other',
]);
const entry = z.object({ at: z.string().datetime().max(30), level, category });
const archive = z.object({
  server: z.string().regex(NAME),
  entries: z.array(entry).max(250),
  truncated: z.boolean(),
});
export const maintenanceReport = z.object({
  seedCleanup: cleanupStatus.optional(),
  retiredServers: z.array(archive).max(KEEP),
});

// ADR 0032 forbids free-form messages, identifiers and URLs even in a
// redacted report. Export only a closed projection of Docker timestamped lines.
function project(server: string, raw: string) {
  const entries = [];
  for (const line of sanitizeDiagnostic(raw).split('\n')) {
    const stamp = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z)\s/u.exec(line)?.[1];
    if (!stamp || !Number.isFinite(Date.parse(stamp))) continue;
    const numeric = /^\s*\{"level":(\d{2}),/u.exec(line.slice(stamp.length))?.[1];
    const severity = numeric ? level.options[Number(numeric) / 10 - 1] : undefined;
    const code = category.options.find((c) => line.includes(c)) ?? 'other';
    entries.push({
      at: new Date(stamp).toISOString(),
      level: severity ?? 'unknown',
      category: code,
    });
  }
  if (!entries.length) return;
  return {
    server,
    entries: entries.slice(-250),
    truncated: raw.startsWith(TRUNCATED) || raw.endsWith('\n[truncated]\n') || entries.length > 250,
  };
}

async function archives(dir: string) {
  const files = [];
  for (const name of await readdir(dir)) {
    if (!name.endsWith('.log') || !NAME.test(name.slice(0, -4))) continue;
    const path = join(dir, name);
    const info = await lstat(path).catch(() => undefined);
    if (info?.isFile() && info.nlink === 1 && info.size <= 65536)
      files.push({ path, server: name.slice(0, -4), mtime: info.mtimeMs });
  }
  const result = [];
  for (const file of files.sort((a, b) => b.mtime - a.mtime)) {
    const raw = await boundedText(file.path, 65536).catch(() => undefined);
    if (!raw) continue;
    const item = project(file.server, raw);
    if (item) result.push(item);
    if (result.length === KEEP) break;
  }
  return result;
}

export async function readMaintenanceReport(root: string) {
  const seedCleanup = await lastCleanup(root);
  const retiredServers = await withDirectory(join(root, RETIRED_SERVER_LOG_DIR), archives).catch(
    () => [],
  );
  return maintenanceReport.parse({ seedCleanup, retiredServers });
}

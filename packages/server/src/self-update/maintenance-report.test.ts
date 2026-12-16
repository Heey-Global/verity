import { readFile } from 'node:fs/promises';
import Fastify from 'fastify';
import { link, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createServerMonitor, installServerMonitoring } from '../metrics/server-monitor.js';
import { lastCleanup, runSeedCleanup } from './cleanup-status.js';
import { archiveRetiredServerLogs, readMaintenanceReport } from './retired-server-logs.js';
import { updaterMaintenanceReport } from './server-update-controller.js';
import { call, startUpdaterStatusServer, updaterControlTokenPath } from './updater-status.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'maint-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const line =
  '2026-12-01T10:01:02.123456789Z {"level":50,"msg":"ENOSPC private-content https://private.test/?token=secret"}\n';
it('exports only the two latest valid, bounded archives through the authenticated socket and admin report', async () => {
  const logs = join(root, 'server-logs');
  await mkdir(logs);
  const file = (n: number) => join(logs, 'verity-managed-server-g' + String(n) + '.log');
  for (const n of [1, 2, 3]) {
    await writeFile(file(n), line.repeat(400));
    await utimes(file(n), n, n);
  }
  await writeFile(file(4), Buffer.from([255]));
  await writeFile(file(5), line.repeat(1000));
  await writeFile(file(6), 'invalid');
  await writeFile(join(logs, 'foreign.log'), line);
  await symlink(file(3), file(7));
  await link(join(logs, 'foreign.log'), file(8));
  const socketPath = join(root, 'control', 'updater.sock');
  const token = 'a'.repeat(32);
  const server = await startUpdaterStatusServer({ socketPath, token, managedRoot: root });
  const app = Fastify();
  try {
    await writeFile(updaterControlTokenPath(socketPath), token);
    const route = { method: 'GET', path: '/v1/maintenance-report' } as const;
    expect((await call({ socketPath, token: 'b'.repeat(32) }, route)).status).toBe(401);
    expect(
      (await call({ socketPath, token }, { ...route, path: route.path + '?file=foreign.log' }))
        .status,
    ).toBe(404);
    await runSeedCleanup(root, 'update-1', async () => undefined);
    installServerMonitoring(app, createServerMonitor({ version: 'test', store: undefined }), () =>
      updaterMaintenanceReport(socketPath),
    );
    const response = await app.inject({ url: '/diagnostics/report' });
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toMatch(/private-content|private.test|update-1|secret"/u);
    const report = response.json<{
      maintenance: Awaited<ReturnType<typeof readMaintenanceReport>>;
    }>().maintenance;
    expect(report.seedCleanup?.outcome).toBe('completed');
    expect(report.retiredServers.map((a) => a.server)).toEqual([
      'verity-managed-server-g3',
      'verity-managed-server-g2',
    ]);
    expect(report.retiredServers[0]?.entries).toHaveLength(250);
    expect(report.retiredServers[0]?.entries[0]).toMatchObject({
      level: 'error',
      category: 'ENOSPC',
    });
    expect(Buffer.byteLength(JSON.stringify(report))).toBeLessThan(65536);
  } finally {
    await app.close();
    await server.close();
  }
});

it('ignores missing and symlinked archive directories and survives an unwritable status path', async () => {
  expect((await readMaintenanceReport(root)).retiredServers).toEqual([]);
  await writeFile(join(root, 'verity-managed-server.log'), line);
  await symlink(root, join(root, 'server-logs'));
  expect((await readMaintenanceReport(root)).retiredServers).toEqual([]);
  const log = vi.fn();
  await archiveRetiredServerLogs({
    managedRoot: root,
    docker: { containerLogs: async () => line },
    containerName: 'verity-managed-server',
    containerId: 'old',
    log,
  });
  expect(log).toHaveBeenCalledOnce();
  await runSeedCleanup(join(root, 'verity-managed-server.log'), 'u', async () => {
    throw new Error('ENOSPC secret');
  });
  expect(await lastCleanup(root)).toBeUndefined();
});

it('persists a safe skip, throttles across calls and stops after success', async () => {
  let time = Date.now();
  const run = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('ambiguous-mount'));
  const retry = () => runSeedCleanup(root, 'u', run, () => time);
  await retry();
  expect(await lastCleanup(root)).toMatchObject({
    at: new Date(time).toISOString(),
    outcome: 'ambiguous-mount',
  });
  time += 29 * 60_000;
  await retry();
  expect(run).toHaveBeenCalledOnce();
  time += 60_000;
  await retry();
  expect((await lastCleanup(root))?.outcome).toBe('completed');
  time += 60 * 60_000;
  await retry();
  expect(run).toHaveBeenCalledTimes(2);
});

it('leaves the admin report available with an offline or older updater', async () => {
  const app = Fastify();
  try {
    installServerMonitoring(
      app,
      createServerMonitor({ version: 'test', store: undefined }),
      async () => {
        throw new Error('updater unavailable');
      },
    );
    const response = await app.inject({ url: '/diagnostics/report' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).not.toHaveProperty('maintenance');
  } finally {
    await app.close();
  }
});

it('retains the most recent complete lines when redaction expands the archive', async () => {
  const raw = ('a'.repeat(50) + ' A=x\n').repeat(990) + line;
  expect(Buffer.byteLength(raw)).toBeLessThan(65536);
  await archiveRetiredServerLogs({
    managedRoot: root,
    docker: { containerLogs: async () => raw },
    containerName: 'verity-managed-server',
    containerId: 'old',
  });
  const kept = await readFile(join(root, 'server-logs', 'verity-managed-server.log'), 'utf8');
  expect(Buffer.byteLength(kept)).toBeLessThanOrEqual(65536);
  expect(kept).not.toContain('A=x');
  expect(kept).toContain('ENOSPC');
  expect((await readMaintenanceReport(root)).retiredServers[0]?.truncated).toBe(true);
});

it('preserves Docker byte truncation even with one projected entry', async () => {
  await archiveRetiredServerLogs({
    managedRoot: root,
    docker: { containerLogs: async () => line + '\n[truncated]\n' },
    containerName: 'verity-managed-server',
    containerId: 'old',
  });
  expect((await readMaintenanceReport(root)).retiredServers[0]?.truncated).toBe(true);
});

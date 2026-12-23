import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuildStorage, BuilderMaintenanceError } from './build-storage.js';

const GiB = 1024 ** 3;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function manager(maintenanceWait?: { timeoutMs: number; pollMs: number }) {
  const directory = mkdtempSync(join(tmpdir(), 'build-activity-'));
  directories.push(directory);
  const report = join(directory, 'storage.json');
  const observedAt = new Date().toISOString();
  writeFileSync(
    report,
    JSON.stringify({
      schemaVersion: 1,
      hostBootId: '11111111-1111-4111-8111-111111111111',
      hostIdentity: 'a'.repeat(64),
      observedAt,
      roots: ['buildkit', 'docker', 'containerd', 'export', 'project'].map((kind) => ({
        kind,
        state: 'available',
        observedAt,
        filesystemId: 'same-filesystem',
        availableBytes: 100 * GiB,
        freeInodes: 100_000,
      })),
    }),
  );
  return new BuildStorage(
    join(directory, 'owned'),
    report,
    { estimateBytes: 8 * GiB, reserveBytes: 2 * GiB, reserveInodes: 1000 },
    () => ({ availableBytes: 100 * GiB, freeInodes: 100_000 }),
    undefined,
    maintenanceWait,
  );
}

describe('build activity', () => {
  it('covers a held lease and builds waiting behind it', async () => {
    const storage = manager();
    expect(storage.buildActive()).toBe(false);
    const first = await storage.admitInTurn();
    expect(storage.buildActive()).toBe(true);
    const second = storage.admitInTurn();
    first.dispose();
    expect(storage.buildActive()).toBe(true);
    (await second).dispose();
    expect(storage.buildActive()).toBe(false);
  });

  it('covers a build waiting out builder maintenance outside the queue', async () => {
    const storage = manager({ timeoutMs: 30_000, pollMs: 10 });
    let maintenance = true;
    const realAdmit = storage.admit.bind(storage);
    vi.spyOn(storage, 'admit').mockImplementation(() => {
      if (maintenance) throw new BuilderMaintenanceError('builder maintenance is in progress');
      return realAdmit();
    });
    const waiting = storage.admitInTurn();
    await setTimeout(30);
    expect(storage.queueState()).toEqual({ waiting: 0 });
    expect(storage.buildActive()).toBe(true);
    maintenance = false;
    (await waiting).dispose();
    expect(storage.buildActive()).toBe(false);
  });
});

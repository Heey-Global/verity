import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BuildStorage, BuilderMaintenanceError, admissionDrainRequested } from './build-storage.js';

const GiB = 1024 ** 3;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function admission() {
  const directory = mkdtempSync(join(tmpdir(), 'build-drain-test-'));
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
  const gate = join(directory, 'gate');
  mkdirSync(join(gate, 'leases'), { recursive: true });
  writeFileSync(join(gate, 'build-admission.lock'), '');
  const manager = new BuildStorage(
    join(directory, 'owned'),
    report,
    { estimateBytes: 8 * GiB, reserveBytes: 2 * GiB, reserveInodes: 1000 },
    () => ({ availableBytes: 100 * GiB, freeInodes: 100_000 }),
    gate,
  );
  return { gate, manager, drain: join(gate, 'admission-drain-requested') };
}

// Builds hold the admission lock shared for their whole run, so with one
// overlapping the next the host's exclusive native BuildKit retirement never
// got its five-second window and stayed "deferred" indefinitely.
describe('host admission drain', () => {
  it('holds new builds as maintenance while a fresh drain request stands', () => {
    const f = admission();
    writeFileSync(f.drain, '');
    expect(() => f.manager.acquire()).toThrow(BuilderMaintenanceError);
    expect(readdirSync(join(f.gate, 'leases'))).toHaveLength(0);
  });
  it('ignores a stale request so a stopped helper cannot hold builds', () => {
    const f = admission();
    writeFileSync(f.drain, '');
    const old = (Date.now() - 5 * 60_000) / 1000;
    utimesSync(f.drain, old, old);
    const lease = f.manager.acquire();
    lease.dispose();
  });
  it('bounds a request by age and rejects future-dated or non-file markers', () => {
    const f = admission();
    expect(admissionDrainRequested(f.gate)).toBe(false);
    writeFileSync(f.drain, '');
    const now = Date.now();
    expect(admissionDrainRequested(f.gate, now)).toBe(true);
    expect(admissionDrainRequested(f.gate, now + 3 * 60_000)).toBe(true);
    expect(admissionDrainRequested(f.gate, now + 4 * 60_000 + 1000)).toBe(false);
    expect(admissionDrainRequested(f.gate, now - 5 * 60_000)).toBe(false);
    rmSync(f.drain);
    mkdirSync(f.drain);
    expect(admissionDrainRequested(f.gate)).toBe(false);
  });
});

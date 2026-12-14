import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BuildStorage } from './build-storage.js';
import { estimateFromPeaks } from './build-peak-history.js';
import { estimateBuildStorageBytes } from './build-storage-policy.js';

const GiB = 1024 ** 3;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const commandOptions = { env: process.env, timeout: 10_000, maxBuffer: 1024 * 1024 };
const owner = { label: 'acme/site', projectId: 'project-a' };
const policy = { estimateBytes: 24 * GiB, reserveBytes: 10 * GiB, reserveInodes: 1000 };

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'build-storage-peaks-'));
  directories.push(directory);
  const root = join(directory, 'build-storage');
  const local = { availableBytes: 100 * GiB, freeInodes: 100_000 };
  // No host report: admission then measures the local filesystem alone.
  const storage = new BuildStorage(root, join(directory, 'absent.json'), policy, () => local);
  return { directory, root, local, storage };
}

/** Free space a build needs to be admitted for `estimate` under the policy. */
const admits = (estimate: number) => estimate + policy.reserveBytes;

describe('build storage peak measurements', () => {
  it('admits the next build of the same inputs for the measured peak', async () => {
    const f = fixture();
    const imageBytes = 20 * GiB;
    const heuristic = estimateBuildStorageBytes(policy, imageBytes);
    const first = await f.storage.admitInTurn(undefined, owner);
    first.reserveBuild(imageBytes, 'verity-devc-site:1 no-cache');
    // The build draws free space down by 6 GiB while its command runs; the
    // two-second sample has to see it, so the command outlasts one interval.
    f.local.availableBytes = 94 * GiB;
    await first.run(process.execPath, ['-e', 'setTimeout(() => {}, 2500)'], commandOptions);
    f.local.availableBytes = 97 * GiB;
    first.dispose();

    const measured = estimateFromPeaks([6 * GiB])!;
    expect(measured).toBeLessThan(heuristic);
    // Enough for the measured peak, far too little for the image-size heuristic.
    // One byte less is refused: the lowest sample during the build counts, not
    // the level the build ended at.
    f.local.availableBytes = admits(measured) - 1;
    const short = await f.storage.admitInTurn(undefined, owner);
    expect(() => short.reserveBuild(imageBytes, 'verity-devc-site:1 no-cache')).toThrow(
      'admission rejected',
    );
    short.dispose();
    f.local.availableBytes = admits(measured);
    const second = await f.storage.admitInTurn(undefined, owner);
    expect(() => second.reserveBuild(imageBytes, 'verity-devc-site:1 no-cache')).not.toThrow();
    second.dispose();

    // Other inputs of the same project are not comparable and keep the heuristic.
    const third = await f.storage.admitInTurn(undefined, owner);
    expect(() => third.reserveBuild(imageBytes, 'verity-devc-site:2')).toThrow(
      `requires ${String(heuristic / GiB)} GiB estimated growth`,
    );
    third.dispose();
    // Nor is another project building the same inputs.
    const fourth = await f.storage.admitInTurn(undefined, { label: 'b', projectId: 'project-b' });
    expect(() => fourth.reserveBuild(imageBytes, 'verity-devc-site:1 no-cache')).toThrow(
      'admission rejected',
    );
    fourth.dispose();
  }, 20_000);

  it('takes a build that drew next to nothing for an unmeasured one', async () => {
    const f = fixture();
    const blind = await f.storage.admitInTurn(undefined, owner);
    blind.reserveBuild(20 * GiB, 'inputs');
    f.local.availableBytes -= 100 * 1024 ** 2;
    await blind.run(process.execPath, ['-e', ''], commandOptions);
    blind.dispose();
    // Its writes went where the samples do not reach. Recording the draw
    // would admit the next rebuild at the 4 GiB floor.
    f.local.availableBytes = admits(4 * GiB);
    const next = await f.storage.admitInTurn(undefined, owner);
    expect(() => next.reserveBuild(20 * GiB, 'inputs')).toThrow('requires 42 GiB estimated growth');
    next.dispose();
  });

  it('learns nothing from a build whose command failed', async () => {
    const f = fixture();
    const lease = await f.storage.admitInTurn(undefined, owner);
    lease.reserveBuild(20 * GiB, 'inputs');
    f.local.availableBytes = 99 * GiB;
    await expect(
      lease.run(process.execPath, ['-e', 'process.exit(3)'], commandOptions),
    ).rejects.toThrow();
    lease.dispose();
    f.local.availableBytes = admits(estimateFromPeaks([GiB])!);
    const next = await f.storage.admitInTurn(undefined, owner);
    expect(() => next.reserveBuild(20 * GiB, 'inputs')).toThrow('admission rejected');
    next.dispose();
  });

  it('keeps its history outside the attempt root', async () => {
    const f = fixture();
    const lease = await f.storage.admitInTurn(undefined, owner);
    lease.reserveBuild(undefined, 'inputs');
    await lease.run(process.execPath, ['-e', ''], commandOptions);
    f.local.availableBytes -= 2 * GiB;
    lease.dispose();
    // The root must read as empty once no attempt is left: host retirement
    // waits for exactly that, and a history file inside it would block it forever.
    expect(readdirSync(f.root)).toEqual([]);
    expect(f.storage.retirementInventoryEmpty()).toBe(true);
    expect(readdirSync(f.directory)).toContain('build-storage-peaks.json');
  });

  it('falls back to the heuristic when the history is damaged', async () => {
    const f = fixture();
    writeFileSync(`${f.root}-peaks.json`, '{"version":1,"builds":"none"}');
    f.local.availableBytes = admits(4 * GiB);
    const lease = await f.storage.admitInTurn(undefined, owner);
    expect(() => lease.reserveBuild(20 * GiB, 'inputs')).toThrow(
      'requires 42 GiB estimated growth',
    );
    lease.dispose();
  });
});

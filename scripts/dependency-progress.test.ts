import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

const { dependencyProgress, waitForDependencyProgress } = (await import(
  pathToFileURL(resolve('agent-seed/bin/verity-dependency-storage.mjs')).href
)) as {
  dependencyProgress: (
    path: string,
    now: () => number,
  ) => { begin: (phase: string) => void; file: () => void; clear: () => void };
  waitForDependencyProgress: (
    path: string,
    operation: string,
    acquire: (args: string[]) => Promise<number>,
    checkCancellation: () => void,
    clock: { now: () => number },
    now: () => number,
    log: (message: string) => void,
  ) => Promise<number>;
};

describe('central dependency progress', () => {
  function simulation() {
    const directory = mkdtempSync(join(tmpdir(), 'progress-'));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, 'inventory.progress.json');
    let time = 0;
    const now = () => time;
    const owner = dependencyProgress(path, now);
    const logs: string[] = [];
    function wait(
      step: (elapsed: number) => number,
      checkCancellation: () => void = () => undefined,
    ) {
      return waitForDependencyProgress(
        path,
        'central preparation',
        async (args) => {
          time += Number(args[1]) * 1000;
          return step(time);
        },
        checkCancellation,
        { now },
        now,
        (message) => logs.push(message),
      );
    }
    return { path, owner, wait, logs, now };
  }
  it('stops between lock attempts on cancellation', async () => {
    const { wait, now } = simulation();
    await expect(
      wait(
        () => 75,
        () => {
          if (now() >= 10000) throw new Error('interrupted');
        },
      ),
    ).rejects.toThrow('interrupted');
    expect(now()).toBe(10000);
  });
  it('throttles writes while publishing new phases immediately', () => {
    const { path } = simulation();
    let time = 0;
    const writer = dependencyProgress(path, () => time);
    writer.begin('sealing');
    const initial = readFileSync(path, 'utf8');
    time = 9999;
    writer.file();
    expect(readFileSync(path, 'utf8')).toBe(initial);
    time = 10000;
    writer.file();
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ files: 2, phase: 'sealing' });
    writer.begin('comparing');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ files: 0, phase: 'comparing' });
  });
  it('propagates a lock error without retrying or claiming ownership', async () => {
    const { wait, now } = simulation();
    await expect(wait(() => 1)).resolves.toBe(1);
    expect(now()).toBe(10000);
  });
  it('waits through 16 minutes of comparison and acquires only after release', async () => {
    const { owner, wait, logs, path } = simulation();
    owner.begin('comparing');
    await expect(
      wait((elapsed) => {
        if (elapsed > 960000) return 0;
        owner.file();
        return 75;
      }),
    ).resolves.toBe(0);
    expect(logs).toHaveLength(33);
    expect(logs.at(-1)).toContain('960s, comparing, 96 files');
    owner.clear();
    expect(existsSync(path)).toBe(false);
  });
  it('follows sustained progress after another waiter takes the lock', async () => {
    const { owner, wait, path, now } = simulation();
    const next = dependencyProgress(path, now);
    owner.begin('comparing');
    await expect(
      wait((elapsed) => {
        if (elapsed === 40000) next.begin('activating');
        else if (elapsed < 40000) owner.file();
        else if (elapsed <= 200000) next.file();
        else return 0;
        return 75;
      }),
    ).resolves.toBe(0);
    expect(now()).toBe(210000);
  });
  it('extends for a phase transition but stops after the owner dies', async () => {
    const { owner, wait, now } = simulation();
    owner.begin('sealing');
    await expect(
      wait((elapsed) => {
        if (elapsed === 80000) owner.begin('comparing');
        return 75;
      }),
    ).rejects.toThrow('90 seconds without progress');
    expect(now()).toBe(170000);
  });
  it.each(['missing', 'invalid', 'stale', 'heartbeat', 'other run', 'regression'])(
    'ignores %s evidence',
    async (mode) => {
      const { owner, wait, now, path, logs } = simulation();
      owner.begin('comparing');
      const baseline = JSON.parse(readFileSync(path, 'utf8'));
      await expect(
        wait((elapsed) => {
          if (mode === 'missing') owner.clear();
          else
            writeFileSync(
              path,
              JSON.stringify({
                ...baseline,
                run: mode === 'other run' ? randomUUID() : baseline.run,
                phase:
                  mode === 'invalid'
                    ? '/private/package'
                    : mode === 'regression'
                      ? 'sealing'
                      : 'comparing',
                files: mode === 'heartbeat' ? 0 : elapsed,
                at: mode === 'stale' ? elapsed - 100000 : elapsed,
              }),
            );
          return 75;
        }),
      ).rejects.toThrow('90 seconds without progress');
      expect(now()).toBe(90000);
      expect(logs.join(' ')).not.toContain('/private');
    },
  );
  it('caps continuous progress at 30 minutes', async () => {
    const { owner, wait, now } = simulation();
    owner.begin('activating');
    await expect(
      wait(() => {
        owner.file();
        return 75;
      }),
    ).rejects.toThrow('30 minutes total');
    expect(now()).toBe(1800000);
  });
});

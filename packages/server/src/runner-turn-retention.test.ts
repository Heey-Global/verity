import { spawn, type ChildProcess } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TURN_RETENTION_MS,
  handleSupervisorRequest,
  readTurnState,
  retainSettledTurns,
  scheduleTurnRetention,
} from '../../../features/verity-sandbox-toolkit/bin/verity-runner-supervisor.mjs';

const roots: string[] = [];
const holders: ChildProcess[] = [];
afterEach(async () => {
  for (const holder of holders.splice(0)) killGroup(holder);
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** The holder runs in its own process group: `sleep` inherits the lock descriptor. */
function killGroup(holder: ChildProcess) {
  try {
    process.kill(-holder.pid!, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

const NOW = Date.now();
// Derived from the shipped constant: a retention change must move these fixtures with it.
const OLD = NOW - TURN_RETENTION_MS - 60 * 60_000;
const RECENT = NOW - TURN_RETENTION_MS + 60 * 60_000;

async function runtime() {
  const root = await mkdtemp(join(tmpdir(), 'runner-turn-retention-'));
  roots.push(root);
  await mkdir(join(root, 'turns'), { recursive: true });
  return root;
}

/** A turn directory exactly as the supervisor leaves it, aged to `at`. */
async function turn(
  root: string,
  turnId: string,
  options: { status?: string; at?: number; state?: string | null; workerLock?: boolean } = {},
) {
  const at = options.at ?? OLD;
  const dir = join(root, 'turns', turnId);
  await mkdir(dir);
  if (options.state !== null) {
    await writeFile(
      join(dir, 'state.json'),
      options.state ??
        JSON.stringify({
          protocolVersion: 1,
          turnId,
          startCommandId: `start-${turnId}`,
          runnerInstanceId: 'runner-1',
          sessionId: 'session-1',
          status: options.status ?? 'settled',
          createdAt: at,
          updatedAt: at,
          ...(options.workerLock ? { workerLock: true } : {}),
        }),
    );
  }
  await writeFile(join(dir, 'events.jsonl'), 'x'.repeat(64 * 1024));
  if (options.workerLock) await writeFile(join(dir, 'worker.lock'), '');
  for (const name of ['state.json', 'events.jsonl', 'worker.lock']) {
    await utimes(join(dir, name), at / 1000, at / 1000).catch(() => undefined);
  }
  await utimes(dir, at / 1000, at / 1000);
  return dir;
}

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

describe('settled turn retention', () => {
  it('removes a settled turn unchanged for the retention and reports the freed bytes', async () => {
    const root = await runtime();
    const dir = await turn(root, 'turn-old');
    const report = await retainSettledTurns(root, { now: NOW });
    expect(await exists(dir)).toBe(false);
    expect(report).toMatchObject({ removed: 1, inspected: 1, wrapped: true });
    expect(report.bytesFreed).toBeGreaterThanOrEqual(64 * 1024);
    // A retired id reads as absent, not as a corrupt turn.
    await expect(readTurnState(root, 'turn-old')).resolves.toBeUndefined();
  });

  it('keeps a settled turn whose state or files changed within the retention', async () => {
    const root = await runtime();
    const byState = await turn(root, 'turn-recent', { at: RECENT });
    const byFile = await turn(root, 'turn-touched');
    // An old state but a frame file written since: the newest change decides.
    await utimes(join(byFile, 'events.jsonl'), RECENT / 1000, RECENT / 1000);
    const report = await retainSettledTurns(root, { now: NOW });
    expect(await exists(byState)).toBe(true);
    expect(await exists(byFile)).toBe(true);
    expect(report.removed).toBe(0);
    expect(report.skipped.recent).toBe(2);
  });

  it('keeps unsettled, stateless and unreadable turns however old, and counts them', async () => {
    const root = await runtime();
    const claimed = await turn(root, 'turn-claimed', { status: 'claimed' });
    const running = await turn(root, 'turn-running', { status: 'running' });
    const missing = await turn(root, 'turn-missing', { state: null });
    const invalid = await turn(root, 'turn-invalid', { state: '{not json' });
    const report = await retainSettledTurns(root, { now: NOW });
    for (const dir of [claimed, running, missing, invalid]) expect(await exists(dir)).toBe(true);
    expect(report.removed).toBe(0);
    expect(report.skipped).toMatchObject({ unsettled: 2, missingState: 1, invalidState: 1 });
  });

  it('keeps a settled turn whose worker lock is still held', async () => {
    const root = await runtime();
    const dir = await turn(root, 'turn-locked', { workerLock: true });
    const holder = spawn('flock', [join(dir, 'worker.lock'), '-c', 'echo held; sleep 60'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      detached: true,
    });
    holders.push(holder);
    await new Promise<void>((resolve) => holder.stdout.once('data', () => resolve()));
    const report = await retainSettledTurns(root, { now: NOW });
    expect(await exists(dir)).toBe(true);
    expect(report.skipped.lockHeld).toBe(1);
    const exited = new Promise((resolve) => holder.once('exit', resolve));
    killGroup(holder);
    await exited;
    // The lock it waited for is free now; the same old turn goes on the next pass.
    expect((await retainSettledTurns(root, { now: NOW })).removed).toBe(1);
    expect(await exists(dir)).toBe(false);
  });

  it('bounds removals per pass and resumes the walk where it stopped', async () => {
    const root = await runtime();
    for (const id of ['turn-a', 'turn-b', 'turn-c']) await turn(root, id);
    const first = await retainSettledTurns(root, { now: NOW, maxRemovals: 2 });
    expect(first).toMatchObject({ removed: 2, wrapped: false });
    const second = await retainSettledTurns(root, { now: NOW, maxRemovals: 2 });
    expect(second).toMatchObject({ removed: 1, wrapped: true });
    expect(await exists(join(root, 'turns', 'turn-c'))).toBe(false);
  });

  it('sweeps a directory a crashed pass had already retired', async () => {
    const root = await runtime();
    const leftover = join(root, 'turns', '.retired-turn-crashed');
    await mkdir(leftover);
    await writeFile(join(leftover, 'events.jsonl'), 'frames');
    const report = await retainSettledTurns(root, { now: NOW });
    expect(await exists(leftover)).toBe(false);
    expect(report.removed).toBe(1);
  });

  it('never touches session homes, their transcripts or caches', async () => {
    const root = await runtime();
    const home = join(root, 'session-homes', 'a'.repeat(64));
    const transcript = join(home, 'codex', 'sessions', 'rollout.jsonl');
    await mkdir(join(home, 'codex', 'sessions'), { recursive: true });
    await mkdir(join(home, 'cache'), { recursive: true });
    await writeFile(transcript, 'resume me');
    await writeFile(join(home, 'cache', 'tool.bin'), 'cached');
    for (const path of [transcript, join(home, 'cache', 'tool.bin'), home])
      await utimes(path, OLD / 1000, OLD / 1000);
    await turn(root, 'turn-old');
    await retainSettledTurns(root, { now: NOW });
    await expect(readFile(transcript, 'utf8')).resolves.toBe('resume me');
    await expect(readFile(join(home, 'cache', 'tool.bin'), 'utf8')).resolves.toBe('cached');
  });

  it('runs on its schedule and reports the last pass in the supervisor status', async () => {
    const root = await runtime();
    await turn(root, 'turn-old');
    await turn(root, 'turn-claimed', { status: 'claimed' });
    const stop = scheduleTurnRetention(root, { initialDelayMs: 0, intervalMs: 60_000 });
    try {
      let status: Record<string, unknown> = {};
      for (let attempt = 0; attempt < 200 && status.turnRetention === undefined; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        status = await handleSupervisorRequest(root, 'runner-1', {
          protocolVersion: 1,
          kind: 'status',
        });
      }
      expect(status.turnRetention).toMatchObject({
        removed: 1,
        skipped: { unsettled: 1 },
      });
    } finally {
      stop();
    }
  });
});

// A frame file that outlives its deduplication rows would be ingested again as
// new events on a replay. The supervisor must drop files well before the Server
// prunes the ledger.
it('removes turn files before the Server forgets their frames', async () => {
  const { RUNNER_FRAME_RETENTION_MS } = await import('@verity/store');
  expect(RUNNER_FRAME_RETENTION_MS - TURN_RETENTION_MS).toBeGreaterThanOrEqual(
    2 * 24 * 60 * 60_000,
  );
});

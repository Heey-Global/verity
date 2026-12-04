import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectProcessTree, signalProcessTree } from '@verity/session';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createProcessAgentLoginService, type AgentLoginService } from './agent-login.js';

let root: string;
let originalPath: string | undefined;
const services: AgentLoginService[] = [];
const processes = new Map<number, string>();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'login-lifecycle-'));
  originalPath = process.env.PATH;
  const bin = join(root, 'bin');
  mkdirSync(bin);
  for (const name of ['expect', 'claude', 'codex']) {
    const path = join(bin, name);
    // The stand-in owns a real child in another session, just as a PTY launcher does.
    writeFileSync(
      `${path}.cjs`,
      `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const { join, dirname } = require('node:path');
process.on('SIGTERM', () => {});
const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});process.on('SIGHUP',()=>{});setInterval(()=>{},1000)"], { detached: true, stdio: 'ignore' });
writeFileSync(join(${JSON.stringify(root)}, 'attempt-' + process.pid), JSON.stringify({ dir: dirname(process.env.HOME), pids: [process.pid, child.pid], launcherParent: process.ppid }));
console.log('Open https://claude.com/cai/oauth/authorize?code=true&redirect_uri=callback&code_challenge=challenge&state=state');
setInterval(()=>{},1000);
`,
    );
    writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${path}.cjs" "$@"\n`);
    chmodSync(path, 0o755);
  }
  process.env.PATH = `${bin}:${originalPath ?? ''}`;
});

afterEach(async () => {
  await Promise.all(services.splice(0).map(async (service) => service.close()));
  signalProcessTree(processes, 'SIGKILL');
  processes.clear();
  process.env.PATH = originalPath;
  await new Promise((resolve) => setTimeout(resolve, 50));
  rmSync(root, { recursive: true, force: true });
});

// Process trees are read from /proc, so these regressions only run on Linux.
const linux = process.platform === 'linux';

function alive(pid: number): boolean {
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.[0] !== 'Z';
  } catch {
    return false;
  }
}

async function started(service: AgentLoginService, owner: string) {
  const previous = new Set(readdirSync(root));
  const login = await service.start('claude', owner);
  let dir = '';
  let pids: number[] = [];
  let launcherParent = 0;
  await vi.waitFor(() => {
    const candidate = readdirSync(root).find(
      (name) => name.startsWith('attempt-') && !previous.has(name),
    );
    expect(candidate).toBeDefined();
    ({ dir, pids, launcherParent } = JSON.parse(readFileSync(join(root, candidate!), 'utf8')) as {
      dir: string;
      pids: number[];
      launcherParent: number;
    });
  });
  const owned = new Set([...pids, launcherParent]);
  // The stub launcher's parent is this worker; never schedule it for SIGKILL.
  owned.delete(process.pid);
  for (const [pid, time] of collectProcessTree(process.pid)) {
    if (owned.has(pid)) processes.set(pid, time);
  }
  return { login, dir, pids };
}

it.skipIf(!linux)(
  'times out a stubborn login tree, removes its home, and preserves another person’s login',
  async () => {
    const expiring = createProcessAgentLoginService({
      updateSettings: async () => {},
      sessionTtlMs: 1200,
    });
    const other = createProcessAgentLoginService({ updateSettings: async () => {} });
    services.push(expiring, other);
    const first = await started(expiring, 'first');
    const second = await started(other, 'second');
    await vi.waitFor(
      async () =>
        expect(await expiring.get(first.login.sessionId, 'first')).toMatchObject({
          status: 'failed',
          message: expect.stringContaining('timed out'),
        }),
      { timeout: 4000 },
    );
    await vi.waitFor(
      () => {
        expect(first.pids.map(alive)).toEqual([false, false]);
        expect(existsSync(first.dir)).toBe(false);
      },
      { timeout: 4000 },
    );
    expect(second.pids.map(alive)).toEqual([true, true]);
    expect(await other.get(second.login.sessionId, 'second')).toMatchObject({ status: 'ready' });
  },
);

it.skipIf(!linux)('tears down a stubborn login tree and its home on service shutdown', async () => {
  const service = createProcessAgentLoginService({ updateSettings: async () => {} });
  services.push(service);
  const attempt = await started(service, 'person');
  await service.close();
  await vi.waitFor(
    () => {
      expect(attempt.pids.map(alive)).toEqual([false, false]);
      expect(existsSync(attempt.dir)).toBe(false);
    },
    { timeout: 4000 },
  );
});

// Native Expect exercises its separate PTY session when the test host provides it.
const nativeExpect = process.env.VERITY_TEST_EXPECT_PATH ?? '/usr/bin/expect';
const nativeAvailable =
  existsSync(nativeExpect) &&
  spawnSync(nativeExpect, ['-c', 'spawn /bin/true; expect eof'], { stdio: 'ignore' }).status === 0;
it.skipIf(!linux || !nativeAvailable)('ends a real Expect/PTY login after timeout', async () => {
  const path = join(root, 'bin', 'expect');
  writeFileSync(path, `#!/bin/sh\nexec '${nativeExpect}' "$@"\n`);
  const service = createProcessAgentLoginService({
    updateSettings: async () => {},
    sessionTtlMs: 1200,
  });
  services.push(service);
  const attempt = await started(service, 'person');
  await vi.waitFor(
    () => {
      expect(attempt.pids.map(alive)).toEqual([false, false]);
      expect(existsSync(attempt.dir)).toBe(false);
    },
    { timeout: 5000 },
  );
});

it.skipIf(!linux)('cleans up immediately when the submitted Claude code times out', async () => {
  const service = createProcessAgentLoginService({
    updateSettings: async () => {},
    codeSubmitTimeoutMs: 50,
  });
  services.push(service);
  const attempt = await started(service, 'person');
  await service.submitCode(attempt.login.sessionId, 'synthetic-code', 'person');
  await vi.waitFor(async () =>
    expect(await service.get(attempt.login.sessionId, 'person')).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('code was submitted'),
    }),
  );
  await vi.waitFor(
    () => {
      expect(attempt.pids.map(alive)).toEqual([false, false]);
      expect(existsSync(attempt.dir)).toBe(false);
    },
    { timeout: 4000 },
  );
});

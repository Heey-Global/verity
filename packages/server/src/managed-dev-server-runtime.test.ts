import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ProjectRecord } from '@verity/store';
import { afterEach, describe, expect, it } from 'vitest';
import { DockerProjectRuntime, managedStartScript, type RuntimeRunner } from './project-runtime.js';

const exec = promisify(execFile);

/** Runs the `docker exec` payload in a local shell, so the scripts are exercised
 *  for real rather than compared as strings. */
const localRunner: RuntimeRunner = async (_command, args, opts) => {
  const rest = [...args];
  if (rest.shift() !== 'exec') throw new Error('expected docker exec');
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH };
  while (rest[0]?.startsWith('-')) {
    const flag = rest.shift()!;
    if (flag === '-e') {
      const value = rest.shift()!;
      const eq = value.indexOf('=');
      if (eq === -1) env[value] = opts?.env?.[value];
      else env[value.slice(0, eq)] = value.slice(eq + 1);
    } else if (flag === '--user' || flag === '-w') rest.shift();
  }
  rest.shift(); // container name
  const [program, ...programArgs] = rest;
  const result = await exec(program!, programArgs, { env, timeout: opts?.timeoutMs });
  return { stdout: result.stdout, stderr: result.stderr };
};

const project = {
  id: `managed-test-${String(process.pid)}`,
  containerName: 'local',
} as ProjectRecord;
const runtime = new DockerProjectRuntime({ runner: localRunner });
const roots: string[] = [];
const started: string[] = [];

afterEach(async () => {
  for (const id of started.splice(0)) await runtime.stopManagedServer(project, id);
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});

function worktree(): string {
  const root = mkdtempSync(join(tmpdir(), 'verity-managed-'));
  roots.push(root);
  mkdirSync(join(root, 'app'));
  return root;
}

const waitFor = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 50; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('condition not met');
};

describe('managed dev server runtime scripts', () => {
  // A symlink inside the worktree can point anywhere in the shared sandbox; the
  // start must resolve it and refuse to launch outside this session's worktree.
  it('refuses a subdirectory that is missing or escapes through a symlink', async () => {
    const root = worktree();
    const outside = worktree();
    symlinkSync(outside, join(root, 'escape'));
    const base = { command: 'sleep 30', worktree: root, env: {} };
    expect(
      await runtime.startManagedServer(project, { ...base, instanceId: 'm1', workdir: 'missing' }),
    ).toEqual({ ok: false, reason: 'The subdirectory does not exist in this session' });
    expect(
      await runtime.startManagedServer(project, { ...base, instanceId: 'm2', workdir: 'escape' }),
    ).toEqual({ ok: false, reason: 'The subdirectory leaves the session worktree' });
  });

  // Children inherit the tag, so status and stop still find a server that forked.
  it('tags the process tree, reports it alive, and stops only tagged processes', async () => {
    const root = worktree();
    started.push('m3');
    const untagged = execFile('sleep', ['30']);
    try {
      expect(
        await runtime.startManagedServer(project, {
          instanceId: 'm3',
          command: 'echo "port=$PORT"; sleep 30 & wait',
          worktree: root,
          workdir: 'app',
          env: { PORT: '41000' },
        }),
      ).toEqual({ ok: true });
      await waitFor(async () => (await runtime.managedServerStatus(project, 'm3')).alive);
      await waitFor(async () =>
        (await runtime.managedServerLogs(project, 'm3')).includes('port=41000'),
      );
      await runtime.stopManagedServer(project, 'm3');
      expect(await runtime.managedServerStatus(project, 'm3')).toMatchObject({ alive: false });
      expect(untagged.exitCode).toBeNull();
    } finally {
      untagged.kill();
    }
  });

  it('records the exit code of a command that ends', async () => {
    const root = worktree();
    started.push('m4');
    await runtime.startManagedServer(project, {
      instanceId: 'm4',
      command: 'exit 7',
      worktree: root,
      workdir: '.',
      env: {},
    });
    await waitFor(async () => (await runtime.managedServerStatus(project, 'm4')).exitCode !== null);
    expect(await runtime.managedServerStatus(project, 'm4')).toEqual({ alive: false, exitCode: 7 });
  });
});

// Swapping the checked path must not redirect the launch into a sibling worktree.
it('launches from the directory handle even if its pathname changes during validation', async () => {
  const root = worktree();
  const outside = worktree();
  started.push('m5');
  const wrapper = `pwd() {
    command pwd -P
    if [ "$PWD" = "$SWAP_ROOT/app" ] && [ ! -e "$SWAP_ROOT/swapped" ]; then
      mv "$SWAP_ROOT/app" "$SWAP_ROOT/original"
      ln -s "$SWAP_OUTSIDE" "$SWAP_ROOT/app"
      touch "$SWAP_ROOT/swapped"
    fi
  }
`;
  await exec(
    'sh',
    ['-c', wrapper + managedStartScript(project, 'm5'), 'test', root, 'app', 'touch launched'],
    {
      env: {
        ...process.env,
        SWAP_ROOT: root,
        SWAP_OUTSIDE: outside,
        VERITY_DEV_SERVER_INSTANCE: 'm5',
      },
    },
  );
  await waitFor(
    async () =>
      existsSync(join(root, 'original/launched')) || existsSync(join(outside, 'launched')),
  );
  expect(existsSync(join(root, 'original/launched'))).toBe(true);
  expect(existsSync(join(outside, 'launched'))).toBe(false);
});

describe('managed secret broker transport', () => {
  it('sends secret values only on stdin and uses the broker for lifecycle control', async () => {
    const calls: { args: readonly string[]; opts: Parameters<RuntimeRunner>[2] }[] = [];
    const secret = 'synthetic-only-provider-value';
    const runner: RuntimeRunner = async (_command, args, opts) => {
      calls.push({ args, opts });
      return {
        stdout: JSON.stringify({ ok: true, found: true, alive: true, exitCode: null }),
        stderr: '',
      };
    };
    const secure = new DockerProjectRuntime({ runner, isSecretManagedServer: async () => true });
    const instanceId = '00000000-0000-4000-8000-000000000001';
    expect(
      await secure.startManagedServer(project, {
        instanceId,
        command: 'node server.mjs',
        worktree: '/work/session',
        workdir: '.',
        env: { PORT: '41000' },
        secrets: [{ env: 'API_KEY', value: secret }],
      }),
    ).toEqual({ ok: true });
    expect(calls[0]!.opts?.stdin).toContain(secret);
    expect(JSON.stringify(calls[0]!.args)).not.toContain(secret);
    expect(Object.values(calls[0]!.opts?.env ?? {}).some((value) => value?.includes(secret))).toBe(
      false,
    );
    expect(calls[0]!.args.slice(0, 4)).toEqual(['exec', '-i', '--user', '0']);
    await secure.managedServerStatus(project, instanceId);
    await secure.stopManagedServer(project, instanceId);
    expect(calls.map((call) => (JSON.parse(call.opts!.stdin!) as { kind: string }).kind)).toEqual([
      'managed-secret-start',
      'managed-secret-status',
      'managed-secret-stop',
    ]);
    expect(await secure.managedServerLogs(project, instanceId)).toContain('disabled');
    expect(calls).toHaveLength(3);
  });

  it('never falls back to the raw-log launcher or exposes transport errors when the broker refuses', async () => {
    let count = 0;
    const secure = new DockerProjectRuntime({
      runner: async () => {
        count++;
        throw new Error('synthetic-sensitive-error');
      },
    });
    const result = await secure.startManagedServer(project, {
      instanceId: '00000000-0000-4000-8000-000000000001',
      command: 'node server.mjs',
      worktree: '/work',
      workdir: '.',
      env: {},
      secrets: [{ env: 'API_KEY', value: 'fake-key' }],
    });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('synthetic-sensitive-error');
    expect(count).toBe(2);
  });
});

describe('managed servers holding placeholders (ADR 0036)', () => {
  /** Answers the broker bridge like a broker of the given generation, and records what
   *  the Server asked of it. */
  function broker(status: Record<string, unknown>) {
    const requests: Record<string, unknown>[] = [];
    const runner: RuntimeRunner = async (_command, _args, opts) => {
      const request = JSON.parse(String(opts?.stdin)) as Record<string, unknown>;
      requests.push(request);
      return {
        stdout: JSON.stringify(
          request['kind'] === 'managed-secret-status' ? { ok: true, ...status } : { ok: true },
        ),
        stderr: '',
      };
    };
    return { runtime: new DockerProjectRuntime({ runner }), requests };
  }
  const launch = (runtime: DockerProjectRuntime) =>
    runtime.startManagedServer(project, {
      instanceId: '6f1c1c55-3d6b-4c43-9a3e-2b8f0c6f7d10',
      command: 'npm start',
      worktree: '/w',
      workdir: '.',
      env: {},
      secrets: [{ env: 'API_KEY', value: 'verity-ph-placeholder' }],
      egressProxy: true,
    });

  it('starts behind the connector on a broker that reports it can', async () => {
    const { runtime, requests } = broker({ found: false, managedEgressProxyVersion: 1 });
    await expect(launch(runtime)).resolves.toEqual({ ok: true });
    expect(requests.map((request) => request['kind'])).toEqual([
      'managed-secret-status',
      'managed-secret-start',
    ]);
    expect(requests[1]).toMatchObject({ egressProxy: true });
  });

  it.each([
    ['an older broker', { found: false }],
    ['a broker of another generation', { found: false, managedEgressProxyVersion: 2 }],
  ])('starts nothing on %s, which would ignore the connector', async (_label, status) => {
    const { runtime, requests } = broker(status);
    const result = await launch(runtime);
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain('Update the Sandbox');
    expect(requests.map((request) => request['kind'])).toEqual(['managed-secret-status']);
  });
});

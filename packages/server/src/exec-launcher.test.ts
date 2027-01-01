import { EventEmitter } from 'node:events';
import { execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExecLauncher } from './exec-launcher.js';

const execFileAsync = promisify(execFile);
const node = process.execPath;
const launchers: ExecLauncher[] = [];
const launcher = (options?: ConstructorParameters<typeof ExecLauncher>[0]) => {
  const created = new ExecLauncher(options);
  launchers.push(created);
  return created;
};
afterEach(() => {
  for (const created of launchers.splice(0)) created.close();
});

/** A helper whose lifecycle the test controls. */
function fakeHelper() {
  const sent: { id: number; args: string[] }[] = [];
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    ref: vi.fn(),
    unref: vi.fn(),
    kill: vi.fn(),
    disconnect: vi.fn(),
    send: (message: { id: number; args: string[] }) => sent.push(message),
  });
  return { child: child as unknown as ChildProcess, emitter: child as EventEmitter, sent };
}

describe('ExecLauncher', () => {
  it('starts commands from the helper, not from the Server', async () => {
    const run = launcher();
    const parentOf = async () =>
      Number((await run.run(node, ['-p', 'process.ppid'])).stdout.trim());
    const first = await parentOf();
    // A silent fallback to direct starts would return the right output and
    // still block the Server for every command.
    expect(first).not.toBe(process.pid);
    expect(await parentOf()).toBe(first);
  });

  it.each([
    ['a non-zero exit', ['-e', "console.log('out');console.error('err');process.exit(3)"], {}],
    ['a timeout', ['-e', 'setInterval(()=>{},1000)'], { timeout: 300 }],
    ['too much output', ['-e', "process.stdout.write('x'.repeat(5000))"], { maxBuffer: 1000 }],
  ])('reports %s as execFile does', async (_name, args, options) => {
    const fields = (error: unknown) => {
      const { code, signal, killed, stdout, stderr, message } = error as Record<string, unknown>;
      return { code, signal, killed, stdout, stderr, message };
    };
    const direct = await execFileAsync(node, args, { ...options, encoding: 'utf8' }).catch(fields);
    const launched = await launcher().run(node, args, options).catch(fields);
    expect(launched).toEqual(direct);
    expect(launched).toHaveProperty('message');
  });

  it('reports a missing command and keeps serving', async () => {
    const run = launcher();
    await expect(run.run('/does/not/exist', [])).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(run.run(node, ['-e', 'bad\0argument'])).rejects.toMatchObject({
      code: 'ERR_INVALID_ARG_VALUE',
    });
    expect((await run.run(node, ['-p', '1+1'])).stdout).toBe('2\n');
  });

  it('passes the environment of each call', async () => {
    const run = launcher();
    const read = ['-p', 'process.env.LAUNCH_TEST'];
    expect((await run.run(node, read, { env: { LAUNCH_TEST: 'a' } })).stdout).toBe('a\n');
    process.env.LAUNCH_TEST = 'changed later';
    try {
      expect((await run.run(node, read)).stdout).toBe('changed later\n');
    } finally {
      delete process.env.LAUNCH_TEST;
    }
  });

  it('rejects what a lost helper was running, without repeating it, and starts a new one', async () => {
    const helpers = [fakeHelper(), fakeHelper()];
    let forks = 0;
    const run = launcher({ fork: () => helpers[forks++]!.child });
    const lost = run.run(node, ['-p', '1']);
    helpers[0]!.emitter.emit('message', { ready: true });
    expect(helpers[0]!.sent).toHaveLength(1);
    helpers[0]!.emitter.emit('exit');
    await expect(lost).rejects.toMatchObject({ code: 'LAUNCHER_EXIT' });

    const next = run.run(node, ['-p', '2']);
    helpers[1]!.emitter.emit('message', { ready: true });
    expect(helpers[1]!.sent).toMatchObject([{ args: ['-p', '2'] }]);
    helpers[1]!.emitter.emit('message', {
      id: helpers[1]!.sent[0]!.id,
      stdout: 'two',
      stderr: '',
    });
    await expect(next).resolves.toEqual({ stdout: 'two', stderr: '' });
  });

  it('starts commands directly while the helper cannot start, then tries it again', async () => {
    let now = 0;
    let forks = 0;
    const helper = fakeHelper();
    const run = launcher({
      now: () => now,
      fork: () => {
        forks++;
        return helper.child;
      },
    });
    const waiting = run.run(node, ['-p', '1']);
    helper.emitter.emit('exit');
    expect((await waiting).stdout).toBe('1\n');
    expect((await run.run(node, ['-p', '2'])).stdout).toBe('2\n');
    expect(forks).toBe(1);
    now = 60_000;
    void run.run(node, ['-p', '3']).catch(() => undefined);
    expect(forks).toBe(2);
    helper.emitter.emit('exit');
  });

  it('does not keep an otherwise finished process alive', async () => {
    const url = new URL('./exec-launcher.ts', import.meta.url).href;
    const script = `const {launchExecFile}=await import(${JSON.stringify(url)});
      process.stdout.write((await launchExecFile(process.execPath,['-p','7'])).stdout);`;
    const { stdout } = await execFileAsync(node, ['--input-type=module', '-e', script], {
      timeout: 10_000,
    });
    expect(stdout).toBe('7\n');
  });
});

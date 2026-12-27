import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { runBackupGit } from './git.js';
const fake = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: fake.spawn }));
it('kills an active Git verification on cancellation before releasing the caller', async () => {
  const root = await mkdtemp(join(tmpdir(), 'probe-git-abort-'));
  try {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn<(signal: string) => boolean>(() => {
        queueMicrotask(() => child.emit('close', null));
        return true;
      }),
    });
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    fake.spawn.mockImplementationOnce(() => {
      started();
      return child;
    });
    const controller = new AbortController();
    const result = runBackupGit(root, root, 'fsck', undefined, [], controller.signal);
    await ready;
    controller.abort();
    expect(await result).toBe(false);
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  ['fsck', 61000, 0, undefined, 'ok'],
  ['fsck', 300000, 0, undefined, 'timeout'],
  ['repair', 61000, 0, undefined, 'ok'],
  ['fsck', 0, null, undefined, 'signal'],
  ['fsck', 0, 127, undefined, 'missing'],
  ['fsck', 0, 126, undefined, 'not-executable'],
  ['fsck', 0, null, 'ENOENT', 'missing'],
  ['fsck', 0, null, 'EACCES', 'not-executable'],
  ['fsck', 0, 125, undefined, 'process'],
  ['fsck', 0, 128, undefined, 'process'],
  ['fsck', 0, 1, undefined, 'connectivity'],
] as const)(
  'drains verbose %s for %i ms, exit %s / %s reports %s',
  async (command, delay, code, error, reason) => {
    const root = await mkdtemp(join(tmpdir(), 'git-check-'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: vi.fn(() => true),
      });
      let started!: () => void;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      fake.spawn.mockImplementationOnce(() => {
        started();
        return child;
      });
      const report = vi.fn();
      const result = runBackupGit(root, root, command, undefined, [], undefined, report);
      await ready;
      child.stdout.write(Buffer.alloc(1024 * 1024));
      child.stderr.write('extra');
      await vi.advanceTimersByTimeAsync(delay);
      expect(child.kill).toHaveBeenCalledTimes(reason === 'timeout' ? 1 : 0);
      if (error) child.emit('error', Object.assign(new Error('private'), { code: error }));
      expect(report).not.toHaveBeenCalled();
      child.emit('close', code);
      expect(await result).toBe(reason === 'ok');
      expect(report).toHaveBeenCalledExactlyOnceWith(reason, true);
    } finally {
      vi.useRealTimers();
      await rm(root, { recursive: true, force: true });
    }
  },
);

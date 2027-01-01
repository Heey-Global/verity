import { it, expect, vi } from 'vitest';
import { recordFailure, diagnose, diagnosticSchema, origin } from './diagnostics.js';
import { BackupDestinationError, BackupSpaceError } from './destination.js';
import { BackupFileChangedError, BackupPathError } from './capture-errors.js';
import { BackupLockBusyError } from './repository-lock.js';
it.each([
  [new BackupLockBusyError(), 'repository-locked'],
  [new BackupDestinationError(), 'destination-unavailable'],
  [new BackupSpaceError(), 'space'],
  [new BackupFileChangedError(), 'file-changed'],
  [new BackupPathError(), 'unreadable'],
  [new Error('Git directory has no captured project ownership'), 'git-ownership'],
  [new Error('Backup manifest exceeds limit'), 'size-limit'],
  [
    new Error('private', { cause: new DOMException('private', 'TimeoutError') }),
    'identity-timeout',
  ],
  [Object.assign(new Error('private'), { code: 'EACCES' }), 'unreadable'],
  [new Error('private'), 'unknown'],
] as const)('maps capture errors to closed codes (%s)', (error, reason) => {
  expect(diagnose(error, 'identity')).toEqual({ stage: 'identity', reason });
});
it('rejects arbitrary persisted reasons and separates deadline, cancellation and staging failures', () => {
  expect(diagnosticSchema.safeParse({ stage: 'git', reason: 'private' }).success).toBe(false);
  expect(
    diagnose({}, 'waiting', AbortSignal.abort(new DOMException('', 'TimeoutError'))).reason,
  ).toBe('deadline');
  expect(diagnose({}, 'waiting', AbortSignal.abort()).reason).toBe('interrupted');
  expect(diagnose(Object.assign(new Error(), { code: 'ENOSPC' }), 'git').reason).toBe(
    'staging-space',
  );
});
it('logs what a failed space check compared', () => {
  const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const space = {
      check: 'start' as const,
      roles: ['target' as const],
      resource: 'bytes' as const,
      planned: '100',
      reserve: '10',
      available: '90',
      missing: '20',
    };
    const error = Object.assign(new BackupSpaceError('full'), { shortage: space });
    const signal = new AbortController().signal;
    recordFailure('scheduled', 1, error, 'destination', signal);
    expect(JSON.parse(String(log.mock.calls[0]![0]))).toMatchObject({ reason: 'space', space });
  } finally {
    log.mockRestore();
  }
});
it('names class, code and code location of a failure, but nothing the message quotes', () => {
  const message = "open '/work/private\n    at secret (leak.js:1:1)'";
  const failure = Object.assign(new TypeError(message), { code: 'EMFILE' });
  failure.stack = `TypeError: ${message}\n    at walk (file:///app/dist/backup/filesystem.js:107:15)`;
  expect(origin(failure)).toEqual({ error: 'TypeError', code: 'EMFILE', at: 'filesystem.js:107' });
  const odd = Object.assign(new Error('x'), { name: 'a private name', code: 'a b' });
  odd.stack = 'rewritten\n    at secret (leak.js:1:1)';
  expect(origin(odd)).toEqual({ error: 'unknown' });
  expect(origin('text')).toEqual({ error: 'unknown' });
});

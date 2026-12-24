import { it, expect } from 'vitest';
import { diagnose, diagnosticSchema } from './diagnostics.js';
import { BackupDestinationError, BackupSpaceError } from './destination.js';
import { BackupFileChangedError } from './capture-errors.js';
import { BackupLockBusyError } from './repository-lock.js';
it.each([
  [new BackupLockBusyError(), 'repository-locked'],
  [new BackupDestinationError(), 'destination-unavailable'],
  [new BackupSpaceError(), 'space'],
  [new BackupFileChangedError(), 'file-changed'],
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

import { gitChecks, gitFailure, type GitDiagnostics } from './git-diagnostics.js';
import { StagingSpaceError } from './compact-space.js';
import { z } from 'zod';
import {
  BackupFileChangedError,
  BackupPathError,
  IncompleteBackupError,
} from './capture-errors.js';
import { BackupSpaceError, BackupDestinationError } from './destination.js';
import { BackupLockBusyError } from './repository-lock.js';

export const diagnosticSchema = z
  .object({
    gitReason: gitFailure.optional(),
    stage: z.enum([
      'waiting',
      'preparation',
      'identity',
      'staging',
      'destination',
      'database',
      'inventory',
      'files',
      'git',
      'publication',
    ]),
    reason: z.enum([
      'identity-timeout',
      'repository-locked',
      'destination-unavailable',
      'space',
      'staging-space',
      'database-disconnected',
      'inventory',
      'git-ownership',
      'unreadable',
      'file-changed',
      'incomplete',
      'size-limit',
      'deadline',
      'interrupted',
      'unknown',
    ]),
  })
  .strict();
export type Diagnostic = z.infer<typeof diagnosticSchema>;
export type CaptureStage = Diagnostic['stage'];
export const attemptSchema = z
  .object({
    startedAt: z.number().int().nonnegative(),
    failure: diagnosticSchema.nullable(),
    gitChecks: gitChecks.optional(),
  })
  .strict();
export type Attempt = z.infer<typeof attemptSchema>;

// Keep the original exception available to internal callers without serializing it.
export class PreUpdateFailure extends Error {
  constructor(
    readonly diagnostic: Diagnostic,
    error: unknown,
  ) {
    super('Pre-update backup failed: ' + diagnostic.reason, { cause: error });
  }
}
export function diagnose(error: unknown, stage: CaptureStage, signal?: AbortSignal): Diagnostic {
  const cause = error instanceof Error ? error : undefined;
  if (error instanceof PreUpdateFailure) return error.diagnostic;
  const rawCode = (cause as NodeJS.ErrnoException | undefined)?.code;
  const code = typeof rawCode === 'string' ? rawCode : undefined;
  const message = cause?.message;
  function classify(): Diagnostic['reason'] {
    if (signal?.aborted)
      return signal.reason instanceof Error && signal.reason.name === 'TimeoutError'
        ? 'deadline'
        : 'interrupted';
    if (error instanceof IncompleteBackupError) return 'incomplete';
    if (error instanceof BackupDestinationError) return 'destination-unavailable';
    if (error instanceof StagingSpaceError) return 'staging-space';
    if (error instanceof BackupSpaceError) return 'space';
    if (error instanceof BackupLockBusyError || message === 'Backup repository lock lost')
      return 'repository-locked';
    if (error instanceof BackupFileChangedError || message === 'Backup file changed while reading')
      return 'file-changed';
    if (
      stage === 'identity' &&
      (cause?.name === 'TimeoutError' ||
        (cause?.cause instanceof Error && cause.cause.name === 'TimeoutError'))
    )
      return 'identity-timeout';
    if (cause?.name === 'TimeoutError') return 'deadline';
    if (cause?.name === 'AbortError' || message === 'Backup service is closed')
      return 'interrupted';
    if (code === 'ENOSPC' || code === 'EDQUOT')
      return stage === 'staging' || stage === 'git' ? 'staging-space' : 'space';
    if (
      code === '25P03' ||
      code?.startsWith('08') ||
      ['57P01', '57P02', '57P03', 'ECONNRESET', 'EPIPE', 'ECONNREFUSED'].includes(code ?? '') ||
      message === 'Connection terminated unexpectedly'
    )
      return 'database-disconnected';
    if (message === 'Git directory has no captured project ownership') return 'git-ownership';
    if (
      message?.endsWith('limit exceeded') ||
      message?.endsWith('exceeds limit') ||
      message?.endsWith('exceeds size limit')
    )
      return 'size-limit';
    if (error instanceof BackupPathError) return 'unreadable';
    if (code === 'EACCES' || code === 'EPERM' || code === 'ENOENT') return 'unreadable';
    if (
      stage === 'inventory' ||
      message === 'Database schema changed while opening backup snapshot'
    )
      return 'inventory';
    return 'unknown';
  }
  return { stage, reason: classify() };
}
/**
 * Where a failure came from, for the log: class, code and code location. Never the message,
 * which may quote a file name, a query or a value.
 */
export function origin(error: unknown): { error: string; code?: string; at?: string } {
  const cause = error instanceof Error ? error : undefined;
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  // The stack repeats the message, and a quoted name may look like a frame: read behind it.
  const start = cause?.stack?.indexOf(cause.message) ?? -1;
  const frames = start < 0 ? '' : cause!.stack!.slice(start + cause!.message.length);
  const at = /^\s+at .*?([\w.-]+\.[jt]s:\d+)(?::\d+)?\)?$/m.exec(frames)?.[1];
  return {
    error: cause && /^\w{1,64}$/.test(cause.name) ? cause.name : 'unknown',
    ...(typeof code === 'string' && /^\w{1,64}$/.test(code) ? { code } : {}),
    ...(at === undefined ? {} : { at }),
  };
}
export function recordFailure(
  kind: 'scheduled' | 'manual' | 'pre-update',
  startedAt: number,
  error: unknown,
  stage: CaptureStage,
  signal: AbortSignal,
  git?: GitDiagnostics,
): Diagnostic {
  const diagnostic = diagnose(error, stage, signal);

  if (diagnostic.reason === 'incomplete') Object.assign(diagnostic, git?.failure());
  console.warn(
    JSON.stringify({
      event: 'backup-capture-failed',
      kind,
      startedAt,
      ...diagnostic,
      ...git?.log(),
      ...origin(error),
      ...(error instanceof BackupSpaceError && error.shortage ? { space: error.shortage } : {}),
    }),
  );
  return diagnostic;
}

type Step = 'eligibility' | 'destination' | 'fetch' | 'recheck' | 'checkout' | 'branch-delete';
export interface MergeResetOptions {
  base?: string;
  legacyHead?: { branch: string; sha: string };
  expectedHead?: { branch: string; sha: string };
  confirm?: () => Promise<boolean>;
  trace?: ReturnType<typeof mergeCleanupTrace>;
}

// Never forward a command, remote URL, exception message or stderr to the log.
export function cleanupFailure(error: unknown) {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  // git and docker exec usually return a numeric process status and a transport diagnostic.
  const stderr =
    error instanceof Error && 'stderr' in error && typeof error.stderr === 'string'
      ? error.stderr
      : '';
  if (
    code === 'EACCES' ||
    code === 'EPERM' ||
    /permission denied|access denied|authentication failed|authorization failed|could not read (username|password)|returned error: (401|403)/i.test(
      stderr,
    )
  )
    return 'permission';
  if (code === 'ABORT_ERR') return 'unknown';
  // execFile timeout kills the child locally. Explicit aborts have a separate code.
  if (
    code == null &&
    error instanceof Error &&
    'killed' in error &&
    error.killed === true &&
    'signal' in error &&
    error.signal === 'SIGTERM'
  )
    return 'timeout';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'timeout';
  if (code === 'ECONNRESET' || code === 'EAI_AGAIN') return 'connection';
  if (/connection timed out|operation timed out/i.test(stderr)) return 'timeout';
  if (
    /connection reset by peer|temporary failure in name resolution|could not resolve (host|proxy)|proxy connect aborted|empty reply from server|unexpected disconnect/i.test(
      stderr,
    )
  )
    return 'connection';
  return 'unknown';
}

export function mergeCleanupTrace(write: (fields: Record<string, unknown>) => void) {
  let step: Step = 'eligibility';
  let started = Date.now();
  let checkout: 'unchanged' | 'unknown' | 'detached' = 'unchanged';
  const record = (outcome: 'done' | 'retry' | 'failed' | 'skipped', error?: unknown) => {
    write({
      step,
      checkout,
      outcome,
      durationMs: Date.now() - started,
      ...(error === undefined ? {} : { failure: cleanupFailure(error) }),
    });
  };
  return {
    next(next: Step, retry?: unknown) {
      if (retry === undefined) record('done');
      else record('retry', retry);
      step = next;
      if (step === 'checkout') checkout = 'unknown';
      started = Date.now();
    },
    detached() {
      checkout = 'detached';
    },
    record,
  };
}

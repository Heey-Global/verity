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
  // git and docker exec usually return a numeric process status and a transport diagnostic.
  const stderr =
    error instanceof Error && 'stderr' in error && typeof error.stderr === 'string'
      ? error.stderr
      : '';
  if (/connection timed out|operation timed out/i.test(stderr)) return 'timeout';
  if (/connection reset by peer|temporary failure in name resolution/i.test(stderr))
    return 'connection';
  if (/permission denied|authentication failed/i.test(stderr)) return 'permission';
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

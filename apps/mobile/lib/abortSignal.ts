// Use a structural AbortSignal check so callers work with older native runtimes
// and with cancellation signals that do not provide a reason.

/** Rejection used when a signal without a `reason` has been aborted. */
export class AbortError extends Error {
  constructor() {
    super('The operation was aborted.');
    this.name = 'AbortError';
  }
}

/**
 * Throws when `signal` has been aborted, like `AbortSignal.throwIfAborted()`,
 * but relying only on `aborted`. A runtime that records the abort reason gets
 * that reason thrown, matching the standard method.
 */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted !== true) return;
  const reason: unknown = (signal as { reason?: unknown }).reason;
  throw reason === undefined ? new AbortError() : reason;
}

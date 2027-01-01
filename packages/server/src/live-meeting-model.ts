/** Models wrap JSON in a code fence or a sentence despite the instruction; a strict parse
 * turned such an otherwise valid answer into a failed analysis. */
export function parseModelJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) throw error;
    return JSON.parse(raw.slice(start, end + 1));
  }
}

/**
 * Runs a model call that must not outlive `timeoutMs`. The returned promise settles even
 * when the call ignores its signal, so one hung request cannot hold a queue slot forever.
 */
export async function withModelDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<T> {
  const deadline = new AbortController();
  const combined = AbortSignal.any([signal, deadline.signal]);
  let stop = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    stop = () => reject(new Error('Model request was stopped or timed out'));
    if (combined.aborted) stop();
    else combined.addEventListener('abort', stop, { once: true });
  });
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  try {
    return await Promise.race([run(combined), aborted]);
  } finally {
    clearTimeout(timer);
    combined.removeEventListener('abort', stop);
  }
}

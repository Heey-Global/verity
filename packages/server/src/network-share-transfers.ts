import { randomUUID } from 'node:crypto';
import { projectTransportContinuation } from './project-transport-authority.js';
import { ControlPlaneSessionToolError } from './session-handoff-tool.js';

type Transfer = {
  id: string;
  owner: string;
  kind: 'transfer' | 'deletion';
  invocationId: string | undefined;
  abort: AbortController;
  status: 'running' | 'complete' | 'failed' | 'cancelled';
  finishedAt?: number;
  result?: unknown;
  error?: string;
  settled: Promise<void>;
};

const RETENTION_MS = 60 * 60 * 1000;
/** A hung NAS must not hold staging space and a job slot indefinitely. */
const DEADLINE_MS = 2 * 60 * 60 * 1000;
const ACTIVE_PER_OWNER = 2;
const ACTIVE_TOTAL = 16;
/** Each deletion holds a pooled database connection for its grant lock. */
const ACTIVE_DELETIONS = 4;

export function createNetworkShareTransfers() {
  const transfers = new Map<string, Transfer>();
  const describe = ({ id, status, result, error }: Transfer) => ({
    transferId: id,
    status,
    ...(result === undefined ? {} : { result }),
    ...(error === undefined ? {} : { error }),
  });
  return {
    start(
      owner: string,
      invocationId: string | undefined,
      work: (signal: AbortSignal) => Promise<unknown>,
      kind: Transfer['kind'] = 'transfer',
    ) {
      const continueTransport = projectTransportContinuation();
      if (!continueTransport)
        throw new ControlPlaneSessionToolError(
          'This session transport cannot start a background NAS transfer.',
        );
      let active = 0;
      let mine = 0;
      let deletions = 0;
      for (const [id, transfer] of transfers) {
        if (transfer.finishedAt !== undefined && Date.now() - transfer.finishedAt > RETENTION_MS) {
          transfers.delete(id);
          continue;
        }
        if (transfer.status === 'running') {
          active++;
          if (transfer.owner === owner) mine++;
          if (transfer.kind === 'deletion') deletions++;
        }
        if (invocationId && transfer.owner === owner && transfer.invocationId === invocationId)
          return describe(transfer);
      }
      if (
        mine >= ACTIVE_PER_OWNER ||
        active >= ACTIVE_TOTAL ||
        (kind === 'deletion' && deletions >= ACTIVE_DELETIONS) ||
        transfers.size >= 1000
      )
        throw new ControlPlaneSessionToolError(
          'The server is busy with NAS transfers. Try again shortly.',
        );
      const job: Transfer = {
        id: randomUUID(),
        invocationId,
        owner,
        kind,
        abort: new AbortController(),
        status: 'running',
        settled: Promise.resolve(),
      };
      transfers.set(job.id, job);
      let timedOut = false;
      const deadline = setTimeout(() => {
        timedOut = true;
        job.abort.abort(new Error('NAS operation deadline reached'));
      }, DEADLINE_MS);
      deadline.unref();
      // The control plane owns the promise and revalidates the original turn
      // and transport until cleanup finishes.
      job.settled = continueTransport(job.abort.signal, () => work(job.abort.signal))
        .then(
          (result) => {
            job.status = 'complete';
            job.result = result;
            job.finishedAt = Date.now();
          },
          (error: unknown) => {
            job.status = job.abort.signal.aborted && !timedOut ? 'cancelled' : 'failed';
            // Keep the operation's own account even after cancellation: a
            // stopped deletion reports how much was already removed.
            const message = timedOut
              ? 'The NAS operation exceeded its two-hour limit and was stopped. Check the destination before retrying.'
              : error instanceof ControlPlaneSessionToolError
                ? error.message
                : job.status === 'failed'
                  ? 'NAS transfer stopped. Check source, destination and session access before retrying.'
                  : undefined;
            if (message !== undefined) job.error = message;
            job.finishedAt = Date.now();
          },
        )
        .finally(() => clearTimeout(deadline));
      return describe(job);
    },
    /**
     * Waits for a running job at most `ms` or until `signal` aborts, so short
     * operations still answer in the initiating call.
     */
    async settle(owner: string, id: string, ms: number, signal?: AbortSignal) {
      const job = transfers.get(id);
      if (job?.owner === owner && job.status === 'running') {
        let timer: NodeJS.Timeout | undefined;
        let onAbort: (() => void) | undefined;
        await Promise.race([
          job.settled,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, ms);
            onAbort = resolve;
            signal?.addEventListener('abort', onAbort, { once: true });
          }),
        ]);
        clearTimeout(timer);
        if (onAbort) signal?.removeEventListener('abort', onAbort);
      }
      return this.status(owner, id, false);
    },
    status(owner: string, id: string, cancel: boolean) {
      const job = transfers.get(id);
      if (!job || job.owner !== owner)
        throw new ControlPlaneSessionToolError('No such NAS transfer in this session.');
      if (cancel && job.status === 'running') job.abort.abort();
      return describe(job);
    },
  };
}

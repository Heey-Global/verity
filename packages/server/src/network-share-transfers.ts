import { randomUUID } from 'node:crypto';
import { projectTransportContinuation } from './project-transport-authority.js';
import { ControlPlaneSessionToolError } from './session-handoff-tool.js';

type Transfer = {
  id: string;
  owner: string;
  invocationId: string | undefined;
  abort: AbortController;
  status: 'running' | 'complete' | 'failed' | 'cancelled';
  finishedAt?: number;
  result?: unknown;
  error?: string;
};

const RETENTION_MS = 60 * 60 * 1000;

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
    ) {
      const continueTransport = projectTransportContinuation();
      if (!continueTransport)
        throw new ControlPlaneSessionToolError(
          'This session transport cannot start a background NAS transfer.',
        );
      let active = 0;
      for (const [id, transfer] of transfers) {
        if (transfer.finishedAt !== undefined && Date.now() - transfer.finishedAt > RETENTION_MS) {
          transfers.delete(id);
          continue;
        }
        if (transfer.status === 'running') active++;
        if (invocationId && transfer.owner === owner && transfer.invocationId === invocationId)
          return describe(transfer);
      }
      if (active >= 2 || transfers.size >= 1000)
        throw new ControlPlaneSessionToolError(
          'The server is busy with NAS transfers. Try again shortly.',
        );
      const job: Transfer = {
        id: randomUUID(),
        invocationId,
        owner,
        abort: new AbortController(),
        status: 'running',
      };
      transfers.set(job.id, job);
      // The control plane owns the promise and revalidates the original turn
      // and transport until cleanup finishes.
      void continueTransport(job.abort.signal, () => work(job.abort.signal)).then(
        (result) => {
          job.status = 'complete';
          job.result = result;
          job.finishedAt = Date.now();
        },
        (error: unknown) => {
          job.status = job.abort.signal.aborted ? 'cancelled' : 'failed';
          if (job.status === 'failed')
            job.error =
              error instanceof ControlPlaneSessionToolError
                ? error.message
                : 'NAS transfer stopped. Check source, destination and session access before retrying.';
          job.finishedAt = Date.now();
        },
      );
      return describe(job);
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

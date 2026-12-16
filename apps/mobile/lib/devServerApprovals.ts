import type { ManagedDevServer, SecretDeliveryEntry, VerityClient } from '@verity/mobile';

/** One outstanding approval, presented inside the preview modal or at app level. */
export interface DevServerApprovalRequest {
  client: Pick<VerityClient, 'approveManagedDevServer'>;
  sessionId: string;
  server: ManagedDevServer;
  seen: {
    command: string;
    workdir: string;
    secretBindings?: { secretAlias: string; env: string }[];
    providerSnapshot?: NonNullable<ManagedDevServer['providerSnapshot']>;
  };
  approve: { local?: boolean };
  options: { title: string; action: string; warning: string; preview?: boolean };
  delivery: readonly SecretDeliveryEntry[] | null;
  /** A signed response, an unsigned confirmation, or cancellation. */
  resolve: (servers: ManagedDevServer[] | null | 'allow') => void;
}

let current: DevServerApprovalRequest | undefined;
const listeners = new Map<() => void, boolean>();
const notify = () => listeners.forEach((_, listener) => listener());

export function subscribeDevServerApprovals(listener: () => void, preview = false): () => void {
  listeners.set(listener, preview);
  return () => {
    listeners.delete(listener);
    if (
      current &&
      Boolean(current.options.preview) === preview &&
      ![...listeners.values()].includes(preview)
    )
      current.resolve(null);
  };
}

export function currentDevServerApproval(): DevServerApprovalRequest | undefined {
  return current;
}

/**
 * Shows the card for `server`. While another card is open, which may already be signing,
 * this one fails: replacing it could hide an approval that the Server still records.
 */
export function requestDevServerApproval(
  request: Omit<DevServerApprovalRequest, 'resolve'>,
): Promise<ManagedDevServer[] | null | 'allow'> {
  if (current !== undefined)
    return Promise.reject(new Error('Another server approval is open. Finish it first.'));
  // Without the host nobody could answer, and the caller would wait forever.
  if (![...listeners.values()].includes(request.options.preview === true))
    return Promise.reject(new Error('Approving this server is not available here.'));
  return new Promise((resolve) => {
    current = {
      ...request,
      resolve: (servers) => {
        if (current?.resolve === wrapped) current = undefined;
        notify();
        resolve(servers);
      },
    };
    const wrapped = current.resolve;
    notify();
  });
}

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
  submitting: boolean;
  fail: (error: unknown) => void;
  /** The server response or cancellation. */
  resolve: (servers: ManagedDevServer[] | null) => void;
}

let current: DevServerApprovalRequest | undefined;
// A new preview must never inherit an in-flight request after its owner closes.
let detached = false;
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
    ) {
      if (current.submitting) detached = true;
      else current.resolve(null);
    }
  };
}

export function currentDevServerApproval(): DevServerApprovalRequest | undefined {
  return detached ? undefined : current;
}

/**
 * Shows the card for `server`. While another card is open, which may already be signing,
 * this one fails: replacing it could hide an approval that the Server still records.
 */
export function requestDevServerApproval(
  request: Omit<DevServerApprovalRequest, 'resolve' | 'fail' | 'submitting'>,
): Promise<ManagedDevServer[] | null> {
  if (current !== undefined)
    return Promise.reject(new Error('Another server approval is open. Finish it first.'));
  // Without the host nobody could answer, and the caller would wait forever.
  if (![...listeners.values()].includes(request.options.preview === true))
    return Promise.reject(new Error('Approving this server is not available here.'));
  return new Promise((resolve, reject) => {
    detached = false;
    current = {
      ...request,
      submitting: false,
      fail: (error) => {
        if (current?.resolve !== wrapped) return;
        current = undefined;
        notify();
        reject(error);
      },
      resolve: (servers) => {
        if (current?.resolve !== wrapped || (servers === null && current.submitting)) return;
        current = undefined;
        notify();
        resolve(servers);
      },
    };
    const wrapped = current.resolve;
    notify();
  });
}

// Once dispatched, only the server can determine the outcome. Keep the slot
// occupied even if the native sheet disappears during the request.
export async function submitDevServerApproval(
  request: DevServerApprovalRequest,
  send: () => Promise<ManagedDevServer[]>,
) {
  if (current !== request || current.submitting) return;
  const submission = { ...request, submitting: true };
  current = submission;
  notify();
  try {
    request.resolve(await send());
  } catch (error) {
    if (current !== submission) return;
    if (detached) {
      request.fail(error);
      return;
    }
    current = request;
    notify();
    throw error;
  }
}

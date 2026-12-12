import type { ManagedDevServer, VerityClient } from '@verity/mobile';

/**
 * Approvals of managed dev servers with protected secrets (ADR 0038). They are signed on
 * the approval card rather than in a native dialog; whoever asks waits for the card's
 * answer, which `DevServerApprovalHost` shows once for the whole app.
 */
export interface DevServerApprovalRequest {
  client: Pick<VerityClient, 'approveManagedDevServer'>;
  sessionId: string;
  server: ManagedDevServer;
  seen: {
    command: string;
    workdir: string;
    secretBindings?: { secretAlias: string; env: string }[];
    providerSnapshot?: ManagedDevServer['providerSnapshot'];
  };
  approve: { local?: boolean };
  /** The servers after approval, or null when the person did not approve. */
  resolve: (servers: ManagedDevServer[] | null) => void;
}

let current: DevServerApprovalRequest | undefined;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

export function subscribeDevServerApprovals(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function currentDevServerApproval(): DevServerApprovalRequest | undefined {
  return current;
}

/** Shows the card for `server`; a request still open is answered as not approved. */
export function requestDevServerApproval(
  request: Omit<DevServerApprovalRequest, 'resolve'>,
): Promise<ManagedDevServer[] | null> {
  current?.resolve(null);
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

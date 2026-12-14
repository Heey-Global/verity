import { X509Certificate } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';

import type { AgentGatewayConfiguration } from './agent-gateway-control.js';
import type { ClaudeEgressMtlsMaterial } from './claude-egress-mtls.js';
import {
  refuseTunnel,
  startPlaceholderGateway,
  type PlaceholderGateway,
  type PlaceholderGatewayOptions,
} from './secret-placeholder-gateway.js';
import {
  createPlaceholderLeafIssuer,
  type PlaceholderLeafIssuer,
} from './secret-placeholder-leaf.js';
import { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';

/** What identifies a CA: its certificate's fingerprint, or the text itself when it is
 *  no certificate, which the issuer then refuses with its own reason. */
function caIdentity(cert: string): string {
  try {
    return new X509Certificate(cert).fingerprint256;
  } catch {
    return cert;
  }
}

/** How often expired placeholders are wiped even when nothing asks for them. */
const SWEEP_INTERVAL_MS = 30_000;

/**
 * The placeholder gateway's life in the Safe process (ADR 0036). It listens once the
 * Server configures a CA for it, follows TLS and CA changes, and stops when the section
 * is withdrawn. The registry is offered to the Safe socket only while the gateway
 * listens, so `status` never promises placeholders a sandbox could not exchange.
 */
export interface PlaceholderGatewayController {
  /** The registry while the gateway listens; `undefined` otherwise. */
  registry(): SecretPlaceholderRegistry | undefined;
  configure(
    section: AgentGatewayConfiguration['placeholder'],
    tls: ClaudeEgressMtlsMaterial,
  ): Promise<void>;
  status(): { placeholderReady: boolean; placeholderPort?: number };
  /** Hands a `CONNECT` from another mTLS listener to the gateway; refused with 503
   *  while no gateway runs, so a sandbox can tell it from a host no placeholder covers. */
  acceptTunnel(request: IncomingMessage, socket: Socket, head: Buffer): void;
  /** Revokes placeholders of peers the gateway's bindings no longer give their project. */
  retainPeers(projectOfPeer: (fingerprint: string) => string | undefined): void;
  close(): Promise<void>;
}

export function createPlaceholderGatewayController(options: {
  port: number | undefined;
  host?: string;
  start?: (options: PlaceholderGatewayOptions) => Promise<PlaceholderGateway>;
  createIssuer?: (ca: { cert: string; key: string }) => PlaceholderLeafIssuer;
}): PlaceholderGatewayController {
  // Replaced on every stop: an issue still resolving its value holds the old one, which
  // is closed and refuses it, so nothing outlives a stopped gateway.
  let registry = new SecretPlaceholderRegistry();
  const start = options.start ?? startPlaceholderGateway;
  const createIssuer = options.createIssuer ?? createPlaceholderLeafIssuer;
  let gateway: PlaceholderGateway | undefined;
  let issuer: PlaceholderLeafIssuer | undefined;
  let caCert: string | undefined;
  let closed = false;
  const sweep = setInterval(() => {
    // A throw on a timer tick would stop the whole gateway process.
    try {
      registry.sweep();
    } catch {
      // The next tick or request sweeps again.
    }
  }, SWEEP_INTERVAL_MS);
  sweep.unref();

  const stop = async (): Promise<void> => {
    const running = gateway;
    gateway = undefined;
    issuer = undefined;
    caCert = undefined;
    if (running !== undefined) {
      registry.close();
      registry = new SecretPlaceholderRegistry();
    }
    await running?.close();
  };

  // Configurations and close run one after another, so a close during a start cannot
  // leave a listener behind and two starts never race for the port.
  let queue: Promise<unknown> = Promise.resolve();
  const serialized = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };

  const apply = async (
    section: AgentGatewayConfiguration['placeholder'],
    tls: ClaudeEgressMtlsMaterial,
  ): Promise<void> => {
    // A closed controller stays closed: its sweeper is gone with it.
    if (closed || section === undefined || options.port === undefined) {
      await stop();
      return;
    }
    // The egress mTLS material rotates first: a CA that cannot be used must not hold
    // back the trust the same configuration brings.
    try {
      gateway?.reloadTls(tls);
    } catch (error) {
      await stop();
      throw error;
    }
    // Compared by certificate, so a CA that only differs in its PEM layout is the same.
    const fingerprint = caIdentity(section.ca.cert);
    if (fingerprint !== caCert) {
      let next: PlaceholderLeafIssuer;
      try {
        next = createIssuer(section.ca);
      } catch (error) {
        // Never keep signing with a CA the Server has replaced: stop instead.
        await stop();
        throw error;
      }
      // Running sandboxes trust only the CA they started with, so their placeholders
      // could no longer be exchanged. The gateway restarts and ends them, which the
      // Server sees, rather than leaving them to fail every handshake unnoticed.
      if (caCert !== undefined) await stop();
      issuer = next;
      caCert = fingerprint;
    }
    if (gateway !== undefined) return;
    gateway = await start({
      port: options.port,
      host: options.host ?? '127.0.0.1',
      tls,
      registry,
      issueLeaf: (host) =>
        issuer === undefined ? Promise.reject(new Error('No placeholder CA')) : issuer(host),
    });
  };

  return {
    registry: () => (gateway === undefined ? undefined : registry),
    configure: (section, tls) => serialized(() => apply(section, tls)),
    retainPeers: (projectOfPeer) => registry.retainPeers(projectOfPeer),
    acceptTunnel: (request, socket, head) => {
      if (gateway === undefined) {
        socket.on('error', () => socket.destroy());
        refuseTunnel(socket, '503 Service Unavailable');
        return;
      }
      gateway.acceptTunnel(request, socket, head);
    },
    status: () => ({
      placeholderReady: gateway !== undefined,
      ...(gateway === undefined ? {} : { placeholderPort: gateway.port }),
    }),
    close: () =>
      serialized(async () => {
        closed = true;
        clearInterval(sweep);
        await stop();
      }),
  };
}

import { isIPv4 } from 'node:net';
import type { ContainerCommandRunner } from './devcontainer-lifecycle.js';
import type { SandboxGenerationRef } from './internal-listener.js';
import type { ProjectEgressLifecycle } from './project-egress-lifecycle.js';
import { RUNNER_RUNTIME_GID, RUNNER_RUNTIME_UID } from './runner-boundary-attestation.js';

export class ProtectedRelayUnavailable extends Error {
  constructor(cause: unknown) {
    super(
      'Network protection could not verify the sandbox connection to its relay. Retry startup.',
      { cause },
    );
  }
}

// Only TCP handshakes to the host-confirmed relay. No provider request, DNS
// lookup or credentials. Bound both the in-container process and Docker exec.
export function relayProbe(address: string, codex: boolean): string {
  if (!isIPv4(address)) throw new Error('Invalid relay address');
  return `node -e '
const net = require("node:net");
const timeout = setTimeout(() => process.exit(1), 5000);
const ports = ${codex ? '[8080,8443,8444]' : '[8080,8443]'};
let remaining = ports.length;
function probe(port) {
  const socket = net.connect(port, "${address}");
  socket.setTimeout(800, () => socket.destroy(new Error("timeout")));
  socket.once("error", () => setTimeout(() => probe(port), 150));
  socket.once("connect", () => {
    socket.destroy();
    if (--remaining === 0) clearTimeout(timeout);
  });
}
ports.forEach(probe);'`;
}

export async function verifySandboxRelay(
  egress: ProjectEgressLifecycle,
  identity: SandboxGenerationRef,
  containerId: string,
  hosts: readonly string[] | undefined,
  run: ContainerCommandRunner,
  opts: {
    dockerHostForBuild?: string | undefined;
    runnerRuntimeUid?: number | undefined;
    runnerRuntimeGid?: number | undefined;
  },
): Promise<void> {
  const address = await egress.startSandbox(identity, containerId);
  try {
    if (
      !hosts?.length ||
      hosts.some((entry) => !entry.endsWith(`:${address}`)) ||
      !opts.dockerHostForBuild
    )
      throw new Error('Cannot verify sandbox relay projection');
    const codex = await egress.confirmTransport(identity, containerId, address);
    await run({
      containerName: containerId,
      dockerHost: opts.dockerHostForBuild,
      user: `${String(opts.runnerRuntimeUid ?? RUNNER_RUNTIME_UID)}:${String(opts.runnerRuntimeGid ?? RUNNER_RUNTIME_GID)}`,
      workdir: '/',
      timeoutMs: 8000,
      command: relayProbe(address, codex),
    });
    if ((await egress.confirmTransport(identity, containerId, address)) !== codex)
      throw new Error('Relay policy changed during startup');
  } catch (cause) {
    await egress.prepare(identity);
    throw new ProtectedRelayUnavailable(cause);
  }
}

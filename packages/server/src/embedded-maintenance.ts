import { hostname } from 'node:os';
import type { Database } from '@verity/store';
import type { Kysely } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { sweepContainerdLeases, type LeaseSweepReport } from './containerd-leases.js';
import type { DockerClient } from './docker.js';
import {
  installEmbeddedRunnerFrameRetention,
  pruneWith,
  type RunnerFrameRetentionStatus,
} from './embedded-runner-frame-retention.js';
import { installEmbeddedTrustedCli } from './embedded-trusted-cli.js';

export { createEmbeddedTrustedCli } from './embedded-trusted-cli.js';

const LEASE_SWEEP_INTERVAL_MS = 6 * 60 * 60_000;

/** Periodic housekeeping of the database and the container runtime. */
export async function installEmbeddedMaintenance(
  app: FastifyInstance,
  ctx: Parameters<typeof installEmbeddedTrustedCli>[1] & {
    db: Kysely<Database>;
    projectDocker: DockerClient | undefined;
  },
) {
  await installEmbeddedTrustedCli(app, ctx);
  const status: { containerdLeases: LeaseSweepReport | undefined } = {
    containerdLeases: undefined,
  };
  const docker = ctx.projectDocker;
  // An operator can turn the host-level lease sweep off without a release.
  if (docker && process.env.VERITY_CONTAINERD_LEASE_SWEEP !== 'off') {
    let running = false;
    const sweep = async () => {
      if (running) return;
      running = true;
      try {
        // The helper runs the very image this Server runs, which carries `ctr`.
        const image = await docker
          .inspectContainer(hostname())
          .then((container) => container.image)
          .catch(() => undefined);
        status.containerdLeases = await sweepContainerdLeases({ docker, image, now: Date.now() });
        if (status.containerdLeases.deleted > 0 || status.containerdLeases.error)
          app.log.info({ containerdLeases: status.containerdLeases }, 'containerd lease sweep');
      } finally {
        running = false;
      }
    };
    const first = setTimeout(() => void sweep(), 10 * 60_000);
    const timer = setInterval(() => void sweep(), LEASE_SWEEP_INTERVAL_MS);
    first.unref();
    timer.unref();
    app.addHook('onClose', () => {
      clearTimeout(first);
      clearInterval(timer);
    });
  }
  const runnerFrames = installEmbeddedRunnerFrameRetention(app, pruneWith(ctx.db));
  latest = () => ({ containerdLeases: status.containerdLeases, runnerFrames });
  app.addHook('onClose', () => {
    latest = () => undefined;
  });
}

/**
 * The newest maintenance results of this process, for the runtime
 * diagnostics, which are assembled elsewhere and must not grow the
 * composition root to receive them.
 */
let latest: () =>
  | { containerdLeases: LeaseSweepReport | undefined; runnerFrames: RunnerFrameRetentionStatus }
  | undefined = () => undefined;
export function maintenanceStatus() {
  return latest();
}

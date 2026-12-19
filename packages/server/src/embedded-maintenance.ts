import type { EventStore } from '@verity/store';
import type { FastifyInstance } from 'fastify';
import { installEmbeddedRunnerFrameRetention } from './embedded-runner-frame-retention.js';
import { installEmbeddedTrustedCli } from './embedded-trusted-cli.js';

export { createEmbeddedTrustedCli } from './embedded-trusted-cli.js';

/** Periodic database housekeeping that needs no project or Docker access. */
export async function installEmbeddedMaintenance(
  app: FastifyInstance,
  ctx: Parameters<typeof installEmbeddedTrustedCli>[1] & { eventStore: EventStore },
) {
  await installEmbeddedTrustedCli(app, ctx);
  return { runnerFrames: installEmbeddedRunnerFrameRetention(app, ctx.eventStore) };
}

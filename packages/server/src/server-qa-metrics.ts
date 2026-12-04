import type { FastifyInstance } from 'fastify';
import { withGitHubReader } from './github-rate-budget.js';
import { createQAMetricsCollector } from './qa-metrics-collector.js';
import { qaSwitchedOn } from './server-repair-supervision.js';
import type { ServerContext } from './server-context.js';

/** The collector checks every hour which projects are due for their daily collection. */
const TICK_MS = 3_600_000;

/**
 * QA's daily metrics collection (docs/ci-supervision.md). Does nothing unless
 * the deployment can read project forges.
 */
export function installQAMetrics(
  app: FastifyInstance,
  ctx: ServerContext,
  wiring: { canExecuteAs: (userId: string, projectId: string) => Promise<boolean> },
): void {
  const { deps, lifecycle } = ctx;
  const source = deps.qaMetricsSource;
  if (!source) return;
  const collector = createQAMetricsCollector({
    store: deps.eventStore,
    enabled: () => qaSwitchedOn(deps.eventStore),
    authorized: wiring.canExecuteAs,
    source,
    ...(deps.deferBackgroundForgeReads ? { deferred: deps.deferBackgroundForgeReads } : {}),
    log: app.log,
  });
  lifecycle.every(
    TICK_MS,
    () => {
      void withGitHubReader('qa-monitoring', () => collector.tick()).catch((error: unknown) =>
        app.log.warn({ error }, 'QA metrics collection failed'),
      );
    },
    { startWhenReady: true },
  );
  lifecycle.onClose(() => collector.stop());
}

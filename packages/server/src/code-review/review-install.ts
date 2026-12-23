import type { FastifyInstance } from 'fastify';
import type { CodeReviewStore } from '@verity/store';
import type { DockerClient } from '../docker.js';
import type { ServerContext } from '../server-context.js';
import { createReviewContext, type ReviewContextDeps } from './review-context.js';
import { emitSessionEvent } from '../session-event-writer.js';
import { registerCodeReviewSessionRoutes } from './review-decision-route.js';
import { registerCodeReviewRoute } from './review-route.js';
import { CodeReviewService } from './review-service.js';

/** A review may take this long, export and reviewer together. */
const REVIEW_TIMEOUT_MS = 40 * 60_000;

/** What the embedded server supplies for code review: Docker, the data volume and the relays. */
export type CodeReviewRuntime = Omit<ReviewContextDeps, 'store' | 'repositoryFor' | 'docker'> & {
  docker: DockerClient;
};

const COMPONENT = 'code-review';

/**
 * After a restart: ends every review started before this process as failed —
 * a process that is going away cannot finish it — and removes the containers,
 * networks and volumes of every review that is no longer running. Only reviews
 * started after this process booted keep theirs.
 */
export async function sweepCodeReviews(
  store: Pick<CodeReviewStore, 'failRunning' | 'get'>,
  docker: Pick<
    DockerClient,
    | 'listContainers'
    | 'listVolumes'
    | 'listNetworks'
    | 'removeContainer'
    | 'removeVolume'
    | 'removeNetwork'
  >,
  bootedAt: Date,
): Promise<void> {
  await store.failRunning('The server restarted during the review.', bootedAt);
  const finished = async (labels: Record<string, string> | undefined) => {
    if (labels?.['verity.component'] !== COMPONENT) return false;
    const id = labels['verity.code-review'];
    if (!id) return true;
    // A lookup that fails says nothing: keep what might belong to a live review.
    const review = await store.get(id).then(
      (found) => found ?? null,
      () => undefined,
    );
    return review !== undefined && review?.state !== 'running';
  };
  // The client removes with force, so a container still running goes too.
  for (const container of (await docker.listContainers?.()) ?? [])
    if (await finished(container.labels))
      await docker.removeContainer(container.id).catch(() => undefined);
  // After the containers: Docker keeps a network that still has an endpoint.
  for (const network of (await docker.listNetworks?.()) ?? [])
    if (await finished(network.Labels ?? undefined))
      await docker.removeNetwork?.(network.Id).catch(() => undefined);
  for (const volume of (await docker.listVolumes?.()) ?? [])
    if (await finished(volume.labels))
      await docker.removeVolume?.(volume.name).catch(() => undefined);
}

/** `POST /internal/project/review` with its service, when this server can run reviews. */
export function installCodeReview(
  app: FastifyInstance,
  ctx: ServerContext,
  hooks: {
    /** A receipt of the session changed: its pull requests' `reviewHead` is re-read. */
    receiptChanged?: (sessionId: string) => void;
  } = {},
): void {
  const { deps } = ctx;
  const runtime = deps.codeReview;
  const docker = runtime?.docker;
  const changed = (sessionId: string) => {
    ctx.resources.invalidate(`/sessions/${encodeURIComponent(sessionId)}/code-review`);
    hooks.receiptChanged?.(sessionId);
  };
  const service =
    runtime &&
    docker?.waitContainer &&
    docker.containerLogs &&
    docker.ensureVolume &&
    docker.removeVolume &&
    docker.createReviewNetwork &&
    docker.inspectNetwork &&
    docker.removeNetwork &&
    deps.projectRepository
      ? new CodeReviewService({
          store: deps.eventStore,
          docker: {
            inspectContainer: (id) => docker.inspectContainer(id),
            createContainer: (spec) => docker.createContainer(spec),
            startContainer: (id) => docker.startContainer(id),
            removeContainer: (id, options) => docker.removeContainer(id, options),
            waitContainer: docker.waitContainer.bind(docker),
            containerLogs: docker.containerLogs.bind(docker),
            ensureVolume: docker.ensureVolume.bind(docker),
            removeVolume: docker.removeVolume.bind(docker),
            createReviewNetwork: docker.createReviewNetwork.bind(docker),
            inspectNetwork: docker.inspectNetwork.bind(docker),
            removeNetwork: docker.removeNetwork.bind(docker),
          },
          context: createReviewContext({
            ...runtime,
            store: deps.eventStore,
            repositoryFor: deps.projectRepository,
          }),
          timeoutMs: REVIEW_TIMEOUT_MS,
          lock: runtime.reviewLock,
          changed,
          log: (message, error) => app.log.warn({ err: error }, message),
        })
      : undefined;
  if (service && docker) {
    const bootedAt = new Date();
    app.addHook('onReady', (done) => {
      void sweepCodeReviews(deps.eventStore.codeReviews, docker, bootedAt).catch((error: unknown) =>
        app.log.warn({ err: error }, 'Could not clean up interrupted code reviews'),
      );
      done();
    });
  }
  registerCodeReviewRoute(app, {
    service,
    capabilities: deps.ghTokenCapabilities,
    eventStore: deps.eventStore,
  });
  registerCodeReviewSessionRoutes(app, {
    store: deps.eventStore,
    devices: deps.safeSecrets?.approvalDevices,
    changed,
    notice: async (sessionId, text) => {
      await emitSessionEvent(deps.eventStore, deps.bus, sessionId, {
        t: 'notice',
        text,
        role: 'agent',
      });
    },
  });
}

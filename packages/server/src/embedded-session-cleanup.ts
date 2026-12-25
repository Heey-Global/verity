import type { ServerDeps } from './server-deps.js';
import type { createRunnerArtifactPurge } from './runner-artifact-purge.js';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { EventStore } from '@verity/store';
import type { EmbeddedServerConfig } from './embedded-types.js';
import { candidateRunnerProjectIds, CONTROL_PLANE_RUNNER_PROJECT_ID } from './embedded-support.js';
import { sandboxPersonTag } from './sandbox-identity.js';
import {
  pendingSessionCleanups,
  createSessionCleanupProcessor,
  createSessionCleanupWorker,
  deleteRunnerSessionHome,
} from './pending-session-cleanup.js';
import { purgeSessionArtifacts as purgeSessionArtifactFiles } from './session-artifacts.js';

// Only ENOENT proves absence. A failed probe must never authorize removal
// of a worktree, and diagnostics must not include the runtime path.
function runnerDirectoryExists(root: string, id: string): boolean {
  try {
    return lstatSync(join(root, 'runners', id), { throwIfNoEntry: false }) !== undefined;
  } catch {
    throw new Error('Runner directory lookup failed');
  }
}

export function createEmbeddedSessionCleanup(ctx: {
  dataVolumeRoot: string | undefined;
  config: Pick<EmbeddedServerConfig, 'controlPlaneRunner' | 'sessionHomeDeleteTimeoutMs'>;
  eventStore: EventStore;
  log: () => FastifyInstance['log'];
}) {
  const { dataVolumeRoot, config, eventStore, log } = ctx;
  const cleanupAbort = new AbortController();
  const cleanupProcessor =
    dataVolumeRoot === undefined
      ? undefined
      : createSessionCleanupProcessor({
          root: join(dataVolumeRoot, 'pending-session-cleanup'),
          sessionExists: async (sessionId) =>
            (await eventStore.getSession(sessionId)) !== undefined,
          refreshBindings: async (sessionId) => {
            const deletion = await eventStore.getSessionDeletion(sessionId);
            return deletion
              ? ((
                  JSON.parse(deletion.payload) as {
                    artifactBindings?: { backend: string; backendSessionId: string }[];
                  }
                ).artifactBindings ?? [])
              : [];
          },
          runtimeState: async (projectId) => {
            const runtimeExists = runnerDirectoryExists(dataVolumeRoot, projectId);
            if (projectId === CONTROL_PLANE_RUNNER_PROJECT_ID && config.controlPlaneRunner)
              return runtimeExists ? 'ready' : 'unavailable';
            // A person's own runtime (`u<tag>/<project>`) follows their sandbox.
            const [tag, ownProjectId] = projectId.split('/');
            if (ownProjectId !== undefined && tag !== undefined) {
              const sandbox = (await eventStore.projectSandboxes.list(ownProjectId)).find(
                (candidate) => sandboxPersonTag(candidate.userId) === tag,
              );
              const state =
                sandbox === undefined
                  ? undefined
                  : (await eventStore.projectSandboxes.state(ownProjectId, sandbox.userId))?.state;
              if (!runtimeExists) return state === undefined ? 'absent' : 'unavailable';
              if (state === 'active') return 'ready';
              if (state?.startsWith('sleeping')) return 'sleeping';
              return state === undefined ? 'absent' : 'unavailable';
            }
            const project = await eventStore.getProject(projectId);
            if (!runtimeExists)
              return project === undefined
                ? 'absent'
                : project.state === 'sleeping'
                  ? 'sleeping'
                  : 'unavailable';
            if (project?.state === 'active') return 'ready';
            if (project?.state === 'sleeping') return 'sleeping';
            return 'unavailable';
          },
          deleteHome: (projectId, pending) =>
            deleteRunnerSessionHome(
              join(dataVolumeRoot, 'runners', projectId, 'supervisor.sock'),
              pending.sessionId,
              config.sessionHomeDeleteTimeoutMs,
            ),
          purgeArtifacts: async (projectId, pending) => {
            const result = await purgeSessionArtifactFiles({
              runtimeDir: join(dataVolumeRoot, 'runners', projectId),
              sandboxCwd: pending.sandboxCwd,
              sessionId: pending.sessionId,
              bindings: pending.bindings,
              scope: 'session-delete',
            });
            if (result.outsideRuntime.length > 0 || result.unknownBackends.length > 0)
              return 'unsafe';
            return result.failed.length === 0 && !result.unresolved ? 'clean' : 'retry';
          },
          report: (projectId, pending, reason, error) =>
            log().warn(
              { err: error, sessionId: pending.sessionId, projectId, reason },
              reason === 'unsafe'
                ? 'verity: session artifact cleanup requires attention'
                : 'verity: runner session cleanup deferred with backoff',
            ),
          stopped: () => cleanupAbort.signal.aborted,
        });
  const runPendingCleanup =
    cleanupProcessor === undefined
      ? undefined
      : (projectId: string) => cleanupProcessor.run(projectId);
  const sessionCleanupWorker =
    cleanupProcessor === undefined
      ? undefined
      : createSessionCleanupWorker(
          () => cleanupProcessor.run(),
          (error) => log().warn({ err: error }, 'verity: pending cleanup scan failed'),
        );
  return { cleanupAbort, cleanupProcessor, runPendingCleanup, sessionCleanupWorker };
}

export function createEmbeddedSessionCleanupBindings(ctx: {
  dataVolumeRoot: string | undefined;
  config: Pick<EmbeddedServerConfig, 'runnerSupervisor' | 'controlPlaneRunner'>;
  eventStore: Partial<Pick<EventStore, 'projectSandboxes' | 'updateSessionDeletionPayload'>> &
    Pick<EventStore, 'getSessionDeletion' | 'getProject' | 'getSessionBackendStates'>;
  purgeRunnerArtifacts: ReturnType<typeof createRunnerArtifactPurge> | undefined;
  sessionSandboxCwd: (worktree: string) => string;
  cleanupProcessor: ReturnType<typeof createEmbeddedSessionCleanup>['cleanupProcessor'];
  sessionCleanupWorker: ReturnType<typeof createEmbeddedSessionCleanup>['sessionCleanupWorker'];
}): Pick<
  ServerDeps,
  | 'capturedCleanupRunners'
  | 'scheduleSessionCleanup'
  | 'cleanupDeletedSessionRuntime'
  | 'queueSessionArtifacts'
> {
  const {
    dataVolumeRoot,
    config,
    eventStore,
    purgeRunnerArtifacts,
    sessionSandboxCwd,
    cleanupProcessor,
    sessionCleanupWorker,
  } = ctx;
  return purgeRunnerArtifacts === undefined
    ? {}
    : {
        capturedCleanupRunners: async (id) =>
          (await pendingSessionCleanups(join(dataVolumeRoot!, 'pending-session-cleanup'), id))[0]
            ?.runnerProjectIds ?? [],
        scheduleSessionCleanup: () => sessionCleanupWorker?.run(),
        cleanupDeletedSessionRuntime: async (
          sessionId: string,
          projectId: string | null,
          blocked,
        ) => {
          if (
            config.runnerSupervisor !== true ||
            (projectId === null && !config.controlPlaneRunner)
          )
            return 'not-applicable' as const;
          const cleanupRoot = join(dataVolumeRoot!, 'pending-session-cleanup');
          const before = (await pendingSessionCleanups(cleanupRoot, sessionId)).find(
            (record) => record.sessionId === sessionId,
          );
          const deletion = await eventStore.getSessionDeletion(sessionId);
          const retained = deletion
            ? (JSON.parse(deletion.payload) as {
                session?: { worktree?: string; sessionId?: string; projectId?: string | null };
                cleanupRunners?: string[];
                artifactBindings?: { backend: string; backendSessionId: string }[];
              })
            : undefined;
          // Queue files may have been drained by the background worker before
          // this retry. Recover the pre-cascade set and include personal runners
          // on legacy rows that were saved without that snapshot.
          const project = projectId === null ? undefined : await eventStore.getProject(projectId);
          const runners = new Set([
            ...candidateRunnerProjectIds({
              projectId,
              isControlPlaneProject: project?.kind === 'control_plane',
              controlPlaneRunner: config.controlPlaneRunner === true,
            }),
            ...(before?.runnerProjectIds ?? []),
            ...(retained?.cleanupRunners ?? []),
          ]);
          if (
            !retained?.cleanupRunners?.length &&
            !before?.runnerProjectIds.length &&
            projectId !== null &&
            project &&
            eventStore.projectSandboxes
          ) {
            for (const sandbox of await eventStore.projectSandboxes.list(projectId))
              if (!sandbox.projectDefault)
                runners.add(sandboxPersonTag(sandbox.userId) + '/' + projectId);
          }
          const expected = projectId ?? CONTROL_PLANE_RUNNER_PROJECT_ID;
          for (const id of runners) {
            if (
              !/^(?:u[0-9a-f]{16}\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(id) ||
              id.split('/').at(-1) !== expected
            )
              throw new Error('Invalid cleanup runner scope');
          }
          if (deletion?.cleanupPending && !retained?.cleanupRunners?.length) {
            await eventStore.updateSessionDeletionPayload?.(
              sessionId,
              JSON.stringify({ cleanupRunners: [...runners] }),
            );
          }
          const captured =
            retained?.session?.worktree === undefined
              ? undefined
              : {
                  sessionId,
                  sandboxCwd: sessionSandboxCwd(retained.session.worktree),
                  runnerProjectIds: [...runners],
                  bindings: retained.artifactBindings ?? [],
                };
          const fenced = new Set<string>();
          const waiting = new Set<string>();
          await cleanupProcessor?.runSession(
            sessionId,
            captured,
            (state) => waiting.add(state),
            (id) => fenced.add(id),
          );
          const pending = await pendingSessionCleanups(cleanupRoot, sessionId);
          if (pending[0]) {
            const steps = Object.values(pending[0].progress ?? {}).filter(
              (step) => !(step.homeDeleted && step.artifactsDeleted),
            );
            const retry = steps.find((step) => step.failures && (step.retryAt ?? 0) > Date.now());
            blocked?.(
              steps.some((step) => step.parked)
                ? 'artifact_parked'
                : retry
                  ? retry.homeDeleted
                    ? 'artifact_retry'
                    : 'home_retry'
                  : waiting.has('unavailable')
                    ? 'runtime_unavailable'
                    : waiting.has('sleeping')
                      ? 'runtime_sleeping'
                      : 'runtime_waiting',
            );
            return 'deferred' as const;
          }
          if (
            projectId !== null &&
            (await eventStore.getProject(projectId)) === undefined &&
            ![...runners].some((id) => runnerDirectoryExists(dataVolumeRoot!, id))
          )
            return 'absent' as const;
          // Only fresh broker replies prove termination. An empty queue,
          // an absent directory or a legacy homeDeleted flag cannot do so.
          if (
            captured &&
            deletion?.cleanupPending &&
            retained?.session?.sessionId === sessionId &&
            retained.session.projectId === projectId &&
            runners.size > 0 &&
            eventStore.projectSandboxes &&
            (projectId === null || project) &&
            [...runners].every((id) => fenced.has(id))
          )
            return 'fenced' as const;
          return 'clean' as const;
        },
        queueSessionArtifacts: async (sessionId: string): Promise<void> => {
          // Read the bindings HERE rather than in the helper: this is the delete path,
          // and the rows are about to go with the FK cascade.
          await purgeRunnerArtifacts(
            sessionId,
            await eventStore.getSessionBackendStates(sessionId),
            'session-delete',
          );
        },
      };
}

import type { ProjectRecord } from '@verity/store';
import { DockerError, type ContainerInspect } from './docker.js';
import { originalSandbox, type ProjectRelayBinding } from './project-relay-lifecycle.js';
import { containerGenerationOf, PROJECT_ID_LABEL } from './project-relay-migration.js';
import type { ProvisionerOptions } from './provisioner.js';

interface SandboxSleepHost {
  fingerprint(inspect: ContainerInspect): string;
  relayBinding(project: ProjectRecord, generation: string): Promise<ProjectRelayBinding>;
  failure(message: string, cause?: unknown): Error;
  describe(cause: unknown): string;
}

/** Durable sleep transitions. The caller holds the project's lifecycle mutation barrier. */
export class SandboxSleep {
  constructor(
    private readonly opts: Pick<
      ProvisionerOptions,
      'store' | 'docker' | 'projectRelay' | 'claudeEgressIdentity'
    >,
    private readonly host: SandboxSleepHost,
  ) {}

  async sleep(
    projectId: string,
    options?: {
      shouldRestore?: () => boolean;
      restoreSleepingSince?: Date | null;
      preserveSandboxRepairIntent?: boolean;
    },
  ): Promise<ProjectRecord> {
    const project = await this.opts.store.getProject(projectId);
    if (project === undefined) throw this.host.failure('project gone mid-sleep');
    if (options?.shouldRestore && !options.shouldRestore()) return project;
    if (project.state !== 'active') {
      throw this.host.failure(`project ${projectId} is not active`);
    }
    if (this.opts.projectRelay.sleep === undefined) {
      throw this.host.failure('project relay does not support sleep');
    }
    const inspect = await this.opts.docker.inspectContainer(project.containerName);
    const generation = containerGenerationOf(inspect);
    if (
      !inspect.running ||
      inspect.labels?.[PROJECT_ID_LABEL] !== project.id ||
      generation === undefined
    ) {
      throw this.host.failure(`project ${projectId} has no owned running Sandbox generation`);
    }
    // An explicit wake intent may arrive while Docker inspection is pending.
    if (options?.shouldRestore && !options.shouldRestore()) return project;
    const fingerprint = this.host.fingerprint(inspect);
    const previousSleep = options?.shouldRestore
      ? options.restoreSleepingSince?.getTime()
      : undefined;
    const sleepingSince =
      previousSleep !== undefined && previousSleep > 0 && previousSleep <= Date.now()
        ? new Date(previousSleep)
        : null;
    await this.opts.store.updateProjectSleepState(project.id, 'sleeping_starting', {
      sleepCompatibilityFingerprint: fingerprint,
      sleepingSince,
      wakeStartedAt: null,
      ...(options?.preserveSandboxRepairIntent ? { preserveSandboxRepairIntent: true } : {}),
    });
    try {
      // Revoke/quiesce before stopping: no retained credential remains useful
      // during the interval in which Docker is still draining the Sandbox.
      await this.quiesce(project);
      await this.confirmStopped(project.containerName);
      return (await this.opts.store.updateProjectSleepState(project.id, 'sleeping', {
        sleepCompatibilityFingerprint: fingerprint,
        // A scan or update must not renew the idle-container grace.
        sleepingSince: sleepingSince ?? new Date(),
        wakeStartedAt: null,
      })) as ProjectRecord;
    } catch (cause) {
      const message = `project sleep failed: ${this.host.describe(cause)}`;
      await this.opts.store.updateProjectState(project.id, 'failed', message);
      throw this.host.failure(message, cause);
    }
  }

  async recover(projectId: string): Promise<ProjectRecord> {
    const project = await this.opts.store.getProject(projectId);
    if (project === undefined) throw this.host.failure('project gone during sleep recovery');
    if (project.state !== 'sleeping_starting' || project.sleepCompatibilityFingerprint == null) {
      return project;
    }
    try {
      await this.quiesceAfterRestart(project);
      await this.confirmStopped(project.containerName);
      return (await this.opts.store.updateProjectSleepState(project.id, 'sleeping', {
        sleepCompatibilityFingerprint: project.sleepCompatibilityFingerprint,
        sleepingSince: project.sleepingSince ?? new Date(),
        wakeStartedAt: null,
      })) as ProjectRecord;
    } catch (cause) {
      const message = `project sleep recovery failed: ${this.host.describe(cause)}`;
      await this.opts.store.updateProjectState(project.id, 'failed', message);
      throw this.host.failure(message, cause);
    }
  }

  async quiesce(
    project: ProjectRecord,
    stopTarget: string | false = project.containerName,
  ): Promise<void> {
    const authorityResults = await Promise.allSettled([
      this.opts.projectRelay.sleep?.(originalSandbox(project.id)) ??
        Promise.reject(new Error('project relay does not support sleep')),
      ...(this.opts.claudeEgressIdentity === undefined
        ? []
        : [this.opts.claudeEgressIdentity.revokeProject(project.id)]),
    ]);
    const failures: unknown[] = [];
    for (const result of authorityResults) {
      if (result.status === 'rejected') failures.push(result.reason as unknown);
    }
    // Start Sandbox shutdown only after authority cleanup has settled. Even when
    // revocation failed, still attempt the stop and report every failure together.
    if (stopTarget !== false) {
      try {
        await this.opts.docker.stopContainer(stopTarget);
      } catch (error) {
        if (!(error instanceof DockerError && error.kind === 'container_not_found')) {
          failures.push(error);
        }
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `project sleep cleanup failed: ${project.id}`);
    }
  }

  private async retainedSandboxForRecovery(
    project: ProjectRecord,
  ): Promise<{ id: string; generation: string } | undefined> {
    let inspect: ContainerInspect;
    try {
      inspect = await this.opts.docker.inspectContainer(project.containerName);
    } catch (error) {
      if (error instanceof DockerError && error.kind === 'container_not_found') return undefined;
      throw error;
    }
    const generation = containerGenerationOf(inspect);
    if (inspect.labels?.[PROJECT_ID_LABEL] !== project.id || generation === undefined) {
      throw new Error(`project ${project.id} has no owned retained Sandbox generation`);
    }
    return { id: inspect.id, generation };
  }

  async quiesceAfterRestart(project: ProjectRecord): Promise<void> {
    const failures: unknown[] = [];
    let stopTarget: string | false = false;
    try {
      const retained = await this.retainedSandboxForRecovery(project);
      if (retained !== undefined) {
        stopTarget = retained.id;
        if (this.opts.projectRelay.resume === undefined) {
          throw new Error('project relay does not support recovery adoption');
        }
        await this.opts.projectRelay.resume(
          await this.host.relayBinding(project, retained.generation),
        );
      }
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.quiesce(project, stopTarget);
    } catch (error) {
      failures.push(error);
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `project sleep recovery cleanup failed: ${project.id}`);
    }
  }

  async confirmStopped(containerName: string): Promise<void> {
    try {
      const stopped = await this.opts.docker.inspectContainer(containerName);
      if (stopped.running) throw new Error('Docker still reports the Sandbox as running');
    } catch (error) {
      if (error instanceof DockerError && error.kind === 'container_not_found') return;
      throw error;
    }
  }
}

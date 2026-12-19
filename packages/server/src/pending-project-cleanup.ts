import { spawn, spawnSync } from 'node:child_process';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, rename, rm, rmdir } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import type { Database } from '@verity/store';
import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import type { DockerClient } from './docker.js';
import { projectKnowledgeDir } from './knowledge-folder.js';
import { acquireKnowledgeMutationLock } from './knowledge-mutation-lock.js';
import { createSessionCleanupWorker } from './pending-session-cleanup.js';
import { getProjectInTx } from './project-persistence.js';
import { projectRelayContainerName } from './project-relay-identity.js';
import { CONTAINER_GENERATION_LABEL } from './project-relay-migration.js';
import { projectNodeModulesVolumeName, sandboxPersonTag } from './sandbox-identity.js';

const projectIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/);
const pendingSchema = z.object({
  projectId: projectIdSchema.refine((id) => !/^u[a-f0-9]{16}$/.test(id)),
  createdAt: z.number(),
  queuedAt: z.number(),
  volumeCutoff: z.number(),
  personTags: z.array(z.string().regex(/^u[a-f0-9]{16}$/)),
  failures: z.number().int().nonnegative(),
  retryAt: z.number(),
  reason: z.string().optional(),
  resourcesRemoved: z.boolean().optional(),
  /** When the last "still not removed" error was logged, once a day. */
  reportedAt: z.number().optional(),
});
type Pending = z.infer<typeof pendingSchema>;
// No attempt limit: what fails here is mostly transient (Docker, the database,
// a volume still attached for a moment). Retries back off to once an hour, and
// a project not gone a day after its delete is logged as an error, once a day,
// with the reason; what is left then needs someone with access to the host.
const RETRY_CAP_MS = 3_600_000;
const SESSION_REAP_GRACE_MS = 15 * 60_000;
const REPORT_AFTER_MS = 24 * 3_600_000;
export const PROJECT_CLEANUP_UNRECORDED = 'Project resources could not be fully removed or queued';

// A recursive walk can stall inside the filesystem. Keep it out of the Server
// process and wait for the worker to exit before releasing the restore fence.
export class UnsafeProjectRunnerPathError extends Error {}

const removeRunnerScript = `
  const { rm } = require('node:fs/promises');
  rm(process.argv[1], { recursive: true, force: true }).catch((error) => {
    process.exitCode = error.code === 'EACCES' || error.code === 'EPERM' ? 13 : 1;
  });
`;

async function removeRunnerLocally(path: string): Promise<number | null> {
  const child = spawn(process.execPath, ['--input-type=commonjs', '-e', removeRunnerScript, path], {
    stdio: 'ignore',
  });
  child.unref();
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  timer.unref();
  try {
    return await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
  } finally {
    clearTimeout(timer);
  }
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function writeRecord(path: string, record: Pending): Promise<void> {
  const temp = `${path}.${randomUUID()}`;
  try {
    const file = await open(temp, 'wx', 0o600);
    try {
      await file.writeFile(JSON.stringify(record));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, path);
    await syncDirectory(dirname(path));
  } finally {
    await rm(temp, { force: true });
  }
}

async function directoryExists(path: string): Promise<boolean> {
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (stat === undefined) return false;
  if (!stat.isDirectory()) throw new Error('Runner path is not a directory');
  return true;
}

export function createPendingProjectCleanup(options: {
  db: Kysely<Database>;
  docker: DockerClient;
  root: string;
  dataVolume?: string;
  warn: (fields: Record<string, unknown>, message: string) => void;
  /** For a deleted project still not removed a day later; defaults to `warn`. */
  error?: (fields: Record<string, unknown>, message: string) => void;
  /** Drops the row of a deleted project once nothing of it is left. */
  purgeProject: (projectId: string, createdAt: Date) => Promise<boolean>;
}) {
  const { db, docker, root, dataVolume, warn, purgeProject } = options;
  const logError = options.error ?? warn;
  /** Stops and deletes sessions a project delete left behind; set by the routes. */
  let reapSessions: ((projectId: string) => Promise<void>) | undefined;
  const records = join(root, 'pending-project-cleanup');
  const runners = join(root, 'runners');
  const pathFor = (id: string) => join(records, `${id}.json`);

  /**
   * Remove `<root>/<subpath>`. Files the sandbox user owns refuse the Server
   * (EACCES); those go through a maintenance container that sees only this
   * directory.
   */
  async function removeTree(
    projectId: string,
    subpath: string,
    kind: 'project-runner' | 'project-data',
  ): Promise<void> {
    const path = join(root, subpath);
    const parents = subpath.split('/').slice(0, -1);
    for (let depth = 0; depth <= parents.length; depth++) {
      if (!(await directoryExists(join(root, ...parents.slice(0, depth))))) return;
    }
    if (!(await directoryExists(path))) return;
    const status = await removeRunnerLocally(path);
    if (status !== 0) {
      if (status !== 13 || !dataVolume || !docker.waitContainer)
        throw new Error('Local removal failed');
      // Use the installed Server image, never a project-selected image. The
      // maintenance container sees only this Runner's directory and has no network.
      const self = await docker.inspectContainer(hostname());
      if (!self.imageId || !/^sha256:[a-f0-9]{64}$/.test(self.imageId))
        throw new Error('Trusted maintenance image unavailable');
      const name = `verity-query-${randomUUID()}`;
      const { id } = await docker.createContainer({
        name,
        image: self.imageId,
        restartPolicy: 'no',
        user: '0:0',
        network: 'none',
        readOnlyRootfs: true,
        capDrop: ['ALL'],
        capAdd: ['DAC_OVERRIDE', 'FOWNER'],
        securityOpt: ['no-new-privileges=true'],
        pidsLimit: 16,
        entrypoint: ['/bin/sh', '-ec'],
        command: ['timeout 10 find /runner -xdev -mindepth 1 -delete'],
        volumeMounts: [{ volume: dataVolume, subpath, target: '/runner' }],
        labels: {
          'verity.project-id': projectId,
          'verity.component': 'storage-maintenance',
          'verity.cleanup-kind': kind,
        },
      });
      try {
        await docker.startContainer(id);
        if ((await docker.waitContainer(id, { timeoutMs: 15_000 })) !== 0)
          throw new Error('Maintenance container failed');
      } finally {
        await docker.removeContainer(id);
      }
      if (await directoryExists(path)) await rmdir(path);
    }
    if (await directoryExists(path)) throw new Error('Directory is still present');
  }

  async function removeRunner(projectId: string, personTag?: string): Promise<void> {
    if (!(await directoryExists(runners))) return;
    const subpath =
      personTag === undefined ? `runners/${projectId}` : `runners/${personTag}/${projectId}`;
    await removeTree(projectId, subpath, 'project-runner');
  }

  /**
   * The project's knowledge (Wiki, Raw Sources, extracted text), its Wiki
   * proposals and the document working copies, migrations and archives. Only
   * after the resources and sessions are gone: until then a session can still
   * publish into them.
   */
  async function removeProjectData(projectId: string): Promise<void> {
    const knowledge = projectKnowledgeDir(root, projectId);
    const release = await acquireKnowledgeMutationLock(knowledge);
    try {
      await removeTree(projectId, `knowledge/${projectId}`, 'project-data');
    } finally {
      release();
    }
    for (const parent of [
      'wiki-proposals',
      'document-workspaces',
      'document-migrations',
      'document-archives',
    ]) {
      await removeTree(projectId, `${parent}/${projectId}`, 'project-data');
    }
  }

  async function clean(record: Pending, containerName: string): Promise<void> {
    const { projectId } = record;
    if (!docker.listContainers || !docker.listVolumes || !docker.removeVolume)
      throw new Error('Docker cleanup inventory unavailable');
    const containers = (await docker.listContainers()).filter(
      (container) => container.labels?.['verity.project-id'] === projectId,
    );
    for (const container of containers) {
      const ownedHelper =
        container.labels?.['verity.component'] === 'storage-maintenance' &&
        ['project-runner', 'project-data'].includes(
          container.labels['verity.cleanup-kind'] ?? '',
        ) &&
        container.names?.some((name) => /^verity-query-[a-f0-9-]{36}$/.test(name));
      // A read-only git query container waits up to a minute after its last read.
      const ownedQuery =
        container.labels?.['verity.component'] === undefined &&
        container.names?.some(
          (name) =>
            /^verity-query-[a-f0-9-]{36}$/.test(name) &&
            container.labels?.['verity.session-id'] === name,
        );
      const stopped = ['exited', 'dead'].includes(container.state ?? '');
      const removable = stopped || container.state === 'created';
      const tag = container.labels?.['verity.sandbox-person'];
      const expectedName = tag === undefined ? containerName : `${containerName}--${tag}`;
      const ownedSandbox =
        (removable || container.state === 'running') &&
        (tag === undefined || record.personTags.includes(tag)) &&
        container.names?.includes(expectedName);
      const component = container.labels?.['verity.component'];
      const containerGeneration = container.labels?.[CONTAINER_GENERATION_LABEL];
      const ownedRelay =
        (component === 'project-relay' || component === 'project-broker-relay') &&
        containerGeneration !== undefined &&
        containerGeneration.length > 0 &&
        container.names?.includes(projectRelayContainerName({ projectId, containerGeneration }));
      if (
        ownedSandbox ||
        ((ownedHelper || ownedQuery || ownedRelay) && (removable || container.state === 'running'))
      ) {
        if (container.state === 'running') await docker.stopContainer(container.id);
        await docker.removeContainer(container.id);
      } else if (!['exited', 'dead'].includes(container.state ?? '')) {
        throw new Error('Project still has a live or startable container');
      }
    }
    const baseVolume = projectNodeModulesVolumeName(projectId);
    const failures: string[] = [];
    for (const tag of [undefined, ...record.personTags]) {
      try {
        await removeRunner(projectId, tag);
      } catch {
        failures.push('Runner directory could not be removed');
      }
      const name = tag === undefined ? baseVolume : `${baseVolume}--${tag}`;
      const volume = (await docker.listVolumes()).find((entry) => entry.name === name);
      if (!volume) continue;
      const createdAt = Date.parse(volume.createdAt ?? '');
      if (
        volume.labels['verity.project-id'] !== projectId ||
        volume.labels['verity.sandbox-person'] !== tag ||
        !Number.isFinite(createdAt) ||
        createdAt > record.volumeCutoff
      ) {
        failures.push('Volume ownership could not be confirmed');
        continue;
      }
      try {
        await docker.removeVolume(name);
        if ((await docker.listVolumes()).some((entry) => entry.name === name))
          failures.push('Volume is still present');
      } catch {
        failures.push('Volume could not be removed (it may still be attached)');
      }
    }
    if (failures.length > 0) throw new Error([...new Set(failures)].join('; '));
  }

  /**
   * Projects that were deleted before deletion removed their row, or whose
   * cleanup could not be queued at delete time, are only hidden. Queue them,
   * fenced from the time they were hidden, so they go the same way.
   */
  async function queueHiddenProjects(): Promise<void> {
    const hidden = await db
      .selectFrom('projects')
      .select(['id', 'created_at', 'hidden_at'])
      .where('hidden_at', 'is not', null)
      .where('hidden_at', '<', sql<Date>`'infinity'::timestamptz`)
      .where('state', '=', 'absent')
      .execute();
    for (const project of hidden) {
      if (closing) return;
      if (!(project.hidden_at instanceof Date)) continue;
      const hiddenAt = project.hidden_at.getTime();
      if (!Number.isFinite(hiddenAt)) continue;
      const path = pathFor(project.id);
      const present = await lstat(path).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return false;
          throw error;
        },
      );
      if (present) continue;
      const people = await db
        .selectFrom('project_sandboxes')
        .select('user_id')
        .where('project_id', '=', project.id)
        .where('project_default', '=', false)
        .execute();
      const parsed = pendingSchema.safeParse({
        projectId: project.id,
        createdAt: project.created_at.getTime(),
        queuedAt: hiddenAt,
        volumeCutoff: hiddenAt,
        personTags: people.map((person) => sandboxPersonTag(person.user_id)),
        failures: 0,
        retryAt: 0,
      });
      if (!parsed.success) {
        warn({ projectId: project.id }, 'Deleted project cannot be queued for cleanup');
        continue;
      }
      await writeRecord(path, parsed.data);
      // Irreversible from here on: say which project goes.
      warn({ projectId: project.id }, 'Deleted project queued for permanent removal');
    }
  }

  /** Back off, and once a day after the delete report it as an error. */
  async function recordFailure(
    path: string,
    record: Pending,
    deletedAt: number,
    error: unknown,
  ): Promise<void> {
    const { projectId } = record;
    const failures = record.failures + 1;
    const reason = error instanceof Error ? error.message : 'Project cleanup failed';
    const now = Date.now();
    const overdue =
      now - deletedAt >= REPORT_AFTER_MS && now - (record.reportedAt ?? 0) >= REPORT_AFTER_MS;
    await writeRecord(path, {
      ...record,
      failures,
      reason,
      retryAt: now + Math.min(30_000 * 2 ** Math.min(failures - 1, 20), RETRY_CAP_MS),
      ...(overdue ? { reportedAt: now } : {}),
    });
    if (overdue)
      logError(
        { projectId, failures, reason },
        'Deleted project is still not fully removed a day later; the host needs attention',
      );
    else warn({ projectId, failures, reason }, 'Project resource cleanup did not complete');
  }

  let closing = false;
  async function scanRecords(): Promise<void> {
    // Queued deletes go on even when catching up on older ones fails.
    await queueHiddenProjects().catch((error: unknown) => {
      warn({ err: error }, 'Deleted projects could not be queued for cleanup');
    });
    let attempted = 0;
    for (const name of await readdir(records)) {
      if (closing) break;
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -5);
      if (!projectIdSchema.safeParse(id).success) continue;
      const path = pathFor(id);
      let record: Pending;
      try {
        if (!(await lstat(path)).isFile()) continue;
        record = pendingSchema.parse(JSON.parse(await readFile(path, 'utf8')) as unknown);
      } catch (error) {
        warn({ projectId: id, err: error }, 'Project resource cleanup record could not be read');
        continue;
      }
      if (record.projectId !== id || record.retryAt > Date.now()) continue;
      const project = await getProjectInTx(db, id);
      // The row is normally the last thing to go, so a record without one has
      // finished and only data a late writer left remains. A row removed before
      // the cleanup ran leaves its resources too; with the row gone no project
      // owns that id any more, so they go now, without the sandbox's name.
      if (project === undefined) {
        try {
          if (!record.resourcesRemoved) {
            await clean(record, '');
            record = { ...record, resourcesRemoved: true, failures: 0, retryAt: 0 };
            await writeRecord(path, record);
          }
          await removeProjectData(id);
          await rm(path, { force: true });
        } catch (error) {
          await recordFailure(path, record, record.queuedAt, error);
        }
        continue;
      }
      // The durable record keeps repository re-adds on a distinct ID
      // throughout cleanup, even if a DB connection is interrupted.
      if (
        !(project?.hiddenAt instanceof Date) ||
        !Number.isFinite(project.hiddenAt.getTime()) ||
        project.state !== 'absent' ||
        project.createdAt.getTime() !== record.createdAt ||
        project.hiddenAt.getTime() < record.queuedAt
      )
        continue;
      if (!record.resourcesRemoved) attempted++;
      try {
        if (!record.resourcesRemoved) {
          await clean(record, project.containerName);
          record = { ...record, resourcesRemoved: true, failures: 0, retryAt: 0 };
          await writeRecord(path, record);
        }
        // An interrupted DELETE can leave session rows behind after hideProject.
        // Keep the old ID fenced until a retry reaps them.
        const session = await db
          .selectFrom('sessions')
          .select('session_id')
          .where('project_id', '=', id)
          .limit(1)
          .executeTakeFirst();
        if (session) {
          // The delete request removes them right after hiding the project; ones
          // still there later were left behind (a turn that would not stop), so
          // the Server reaps them itself.
          if (Date.now() - project.hiddenAt.getTime() < SESSION_REAP_GRACE_MS) continue;
          if (!reapSessions) throw new Error('Sessions of the deleted project are still present');
          await reapSessions(id);
          const left = await db
            .selectFrom('sessions')
            .select('session_id')
            .where('project_id', '=', id)
            .limit(1)
            .executeTakeFirst();
          if (left) throw new Error('Sessions of the deleted project could not be removed');
        }
        await removeProjectData(id);
        // Last: the row is what keeps a re-add of the repository on a new ID.
        if (!(await purgeProject(id, project.createdAt)))
          throw new Error('Project record could not be removed');
        // Once more without the row: nothing can write for the project any more.
        await removeProjectData(id);
        await rm(path, { force: true });
      } catch (error) {
        await recordFailure(path, record, project.hiddenAt.getTime(), error);
      }
      if (attempted >= 4) break;
    }
  }

  async function scan(): Promise<void> {
    if (closing || !(await directoryExists(root))) return;
    await mkdir(records, { recursive: true, mode: 0o700 });
    // The inherited descriptor shares the directory's open file description.
    // Keep it open until the scan finishes so competing workers cannot release
    // a record's restore fence while this worker is still removing resources.
    const directory = await open(
      records,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      const lock = spawnSync('flock', ['--exclusive', '--nonblock', '3'], {
        stdio: ['ignore', 'ignore', 'ignore', directory.fd],
        timeout: 1_000,
      });
      if (lock.status === 1) return;
      if (lock.status !== 0 || lock.error) throw new Error('Project cleanup lock unavailable');
      await scanRecords();
    } finally {
      await directory.close();
    }
  }

  const worker = createSessionCleanupWorker(scan, (err) =>
    warn({ err }, 'Project resource cleanup scan failed'),
  );
  return {
    worker,
    /** The routes own session teardown; the worker asks them for leftovers. */
    setSessionReaper(this: void, reaper: (projectId: string) => Promise<void>) {
      reapSessions = reaper;
    },
    async stop() {
      closing = true;
      worker.stop();
      await worker.settled();
    },
    scan,
    async canRestore(this: void, projectId: string, warning: string | null): Promise<boolean> {
      if (!projectIdSchema.safeParse(projectId).success) return false;
      if (warning === PROJECT_CLEANUP_UNRECORDED) return false;
      try {
        await lstat(pathFor(projectId));
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ENOENT';
      }
    },
    async cleanWithoutRecord(
      this: void,
      project: { id: string; createdAt: Date; containerName: string },
      personTags: string[],
    ) {
      const now = Date.now();
      const record = pendingSchema.parse({
        projectId: project.id,
        createdAt: project.createdAt.getTime(),
        queuedAt: now,
        volumeCutoff: now,
        personTags,
        failures: 0,
        retryAt: 0,
      });
      await clean(record, project.containerName);
    },
    async stage(this: void, project: { id: string; createdAt: Date }, personTags: string[]) {
      const parsed = pendingSchema.safeParse({
        projectId: project.id,
        createdAt: project.createdAt.getTime(),
        queuedAt: 0,
        volumeCutoff: Date.now(),
        personTags,
        failures: 0,
        retryAt: 0,
      });
      // A person-runtime parent can share the namespace of an old project ID.
      if (!parsed.success)
        throw new UnsafeProjectRunnerPathError('Project Runner path is ambiguous');
      const { rows } = await sql<{ stamp: Date }>`select now() as stamp`.execute(db);
      const stamp = rows[0]?.stamp;
      if (!(stamp instanceof Date)) throw new Error('Project cleanup database time unavailable');
      await mkdir(records, { recursive: true, mode: 0o700 });
      await syncDirectory(root);
      if (!(await directoryExists(records)))
        throw new Error('Project cleanup directory unavailable');
      await writeRecord(pathFor(project.id), { ...parsed.data, queuedAt: stamp.getTime() });
    },
  };
}

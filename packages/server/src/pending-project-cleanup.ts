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
import { createSessionCleanupWorker } from './pending-session-cleanup.js';
import { getProjectInTx } from './project-persistence.js';
import { projectRelayContainerName } from './project-relay-identity.js';
import { CONTAINER_GENERATION_LABEL } from './project-relay-migration.js';
import { projectNodeModulesVolumeName } from './sandbox-identity.js';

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
});
type Pending = z.infer<typeof pendingSchema>;
const maxAttempts = 8;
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
}) {
  const { db, docker, root, dataVolume, warn } = options;
  const records = join(root, 'pending-project-cleanup');
  const runners = join(root, 'runners');
  const pathFor = (id: string) => join(records, `${id}.json`);

  async function removeRunner(projectId: string, personTag?: string): Promise<void> {
    const parent = personTag === undefined ? runners : join(runners, personTag);
    const path = join(parent, projectId);
    if (
      !(await directoryExists(root)) ||
      !(await directoryExists(runners)) ||
      !(await directoryExists(parent)) ||
      !(await directoryExists(path))
    )
      return;
    const status = await removeRunnerLocally(path);
    if (status !== 0) {
      if (status !== 13 || !dataVolume || !docker.waitContainer)
        throw new Error('Local Runner removal failed');
      // Use the installed Server image, never a project-selected image. The
      // maintenance container sees only this Runner's directory and has no network.
      const self = await docker.inspectContainer(hostname());
      if (!self.imageId || !/^sha256:[a-f0-9]{64}$/.test(self.imageId))
        throw new Error('Trusted maintenance image unavailable');
      const name = `verity-query-${randomUUID()}`;
      const subpath =
        personTag === undefined ? `runners/${projectId}` : `runners/${personTag}/${projectId}`;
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
          'verity.cleanup-kind': 'project-runner',
        },
      });
      try {
        await docker.startContainer(id);
        if ((await docker.waitContainer(id, { timeoutMs: 15_000 })) !== 0)
          throw new Error('Runner maintenance failed');
      } finally {
        await docker.removeContainer(id);
      }
      if (await directoryExists(path)) await rmdir(path);
    }
    if (await directoryExists(path)) throw new Error('Runner directory is still present');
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
        container.labels['verity.cleanup-kind'] === 'project-runner' &&
        container.names?.some((name) => /^verity-query-[a-f0-9-]{36}$/.test(name));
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
        ((ownedHelper || ownedRelay) && (removable || container.state === 'running'))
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

  let closing = false;
  async function scanRecords(): Promise<void> {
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
      if (record.projectId !== id || record.retryAt > Date.now() || record.failures >= maxAttempts)
        continue;
      const project = await getProjectInTx(db, id);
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
        if (!session) await rm(path, { force: true });
      } catch (error) {
        const failures = record.failures + 1;
        const reason = error instanceof Error ? error.message : 'Project cleanup failed';
        await writeRecord(path, {
          ...record,
          failures,
          reason,
          retryAt: Date.now() + Math.min(30_000 * 2 ** (failures - 1), 3_600_000),
        });
        warn({ projectId: id, failures, reason }, 'Project resource cleanup did not complete');
      }
      if (attempted >= 4) break;
    }
  }

  async function scan(): Promise<void> {
    if (closing || !(await directoryExists(records))) return;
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

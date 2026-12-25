import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { it, expect, vi } from 'vitest';
import { SERVER_COMPAT } from '../self-update/compat.js';
import { BackupDestination } from './destination.js';
import { generateBackupKeys } from './crypto.js';
import { writeBackupIdentityFixture } from './testing.js';
import { BackupRepository } from './repository.js';
import { BackupLifecycleCoordinator } from './lifecycle.js';
import { captureCompactInstallation } from './capture.js';
import { CompactStore } from './compact-store.js';
import { migrateProbeDatabase } from './probe-migrate.js';
import { InstallerRestoreStaging, type RestoreStagingDependencies } from './restore-staging.js';
import type { RestoreJob } from './restore-job.js';
import { assertRestoreDatabaseAuthority } from './restore-database-authority.js';

const adminUrl = process.env.VERITY_TEST_SHARED_POSTGRES_URL;
it.skipIf(!adminUrl)(
  'resumes authenticated compact installer staging into a fresh migrated PostgreSQL database',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'compact-installer-'));
    const admin = new pg.Pool({ connectionString: adminUrl!, max: 1 });
    const schema = SERVER_COMPAT.schema.current;
    async function isolated(run: (pool: pg.Pool) => Promise<void>) {
      const name = 'verity_restore_' + randomBytes(16).toString('hex');
      const url = new URL(adminUrl!);
      url.pathname = '/' + name;
      const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
      await admin.query('CREATE DATABASE "' + name + '"');
      try {
        await migrateProbeDatabase({
          VERITY_BACKUP_PROBE_DATABASE_URL: url.toString(),
          VERITY_BACKUP_PROBE_SCHEMA: schema,
        });
        await run(pool);
      } finally {
        await pool.end();
        await admin.query('DROP DATABASE "' + name + '"');
      }
    }
    const base = join(root, 'backup'),
      source = join(root, 'source'),
      state = join(root, 'state');
    let destination: BackupDestination | undefined;
    try {
      const target = randomUUID(),
        installationId = randomUUID(),
        name = installationId + '-r1';
      const { host, recoveryKey } = await generateBackupKeys();
      await mkdir(base);
      await writeFile(join(base, '.verity-backup-target'), target);
      const mount = (destination = await BackupDestination.open(base, target));
      const repository = new BackupRepository(base, state, name, host, mount);
      await repository.initialize();
      await writeBackupIdentityFixture(source, host, installationId);
      for (const scope of ['knowledge', 'workspaces', 'sessions/s', 'archives'])
        await mkdir(join(source, scope), { recursive: true });
      await writeFile(join(source, 'archives', 'record'), 'retained');
      const image = 'ghcr.io/heey-global/verity/verity-server@sha256:' + 'a'.repeat(64);
      await isolated(async (pool) => {
        await pool.query(
          "INSERT INTO projects(id,owner,repo,container_name,state,kind) VALUES ('p','test','repo','old','active','local')",
        );
        await pool.query(
          "INSERT INTO sessions(session_id,worktree,model,project_id) VALUES ('s',$1,'test','p')",
          [join(source, 'sessions/s')],
        );
        await captureCompactInstallation(
          {
            root: source,
            identityRoot: join(source, 'identity'),
            caCiphertext: join(source, 'ca.age'),
            installationId,
            keyGeneration: 1,
            image,
            release: '1.0.0',
            schema,
            architecture: process.arch === 'arm64' ? 'arm64' : 'amd64',
            kind: 'manual',
            connect: () => pool.connect(),
            repository,
            destination: mount,
            lifecycle: new BackupLifecycleCoordinator(),
            signal: new AbortController().signal,
            inventory: async () => ({
              activeTurns: ['s'],
              projects: [
                { id: 'p', state: 'active', archived: false, paths: ['sessions/s'], warnings: [] },
              ],
            }),
            repoKey: async () => randomUUID(),
          },
          { store: new CompactStore(base, state, name, host), sequence: 1 },
        );
      });
      await rm(source, { recursive: true });
      await rm(state, { recursive: true });
      const job: RestoreJob = {
        format: 1,
        id: randomUUID(),
        installationId: randomUUID(),
        phase: 'verifying',
        verified: null,
        startedAt: 1,
        updatedAt: 1,
        selection: {
          format: 2,
          source: base,
          repository: name,
          sequence: 1,
          kind: 'manual',
          newIdentity: false,
        },
      };
      const stageHost = vi.fn(async () => {});
      const deps: RestoreStagingDependencies = {
        root: join(root, 'jobs'),
        liveRoot: join(root, 'new'),
        checkRelease: async (manifest) => {
          expect(manifest).toMatchObject({
            format: 2,
            schema,
            capture: { image, activeTurns: ['s'] },
          });
        },
        supportsRecovery: async (digest) => digest === image,
        withFreshDatabase: async (current, _manifest, bytes, run) => {
          expect(bytes).toBeGreaterThan(0n);
          await isolated(async (pool) => {
            const client = await pool.connect();
            try {
              await run(client);
              expect(await assertRestoreDatabaseAuthority(client, current)).toBe('prepared');
              expect(
                (await client.query("SELECT worktree FROM sessions WHERE session_id='s'")).rows,
              ).toEqual([{ worktree: join(root, 'new/sessions/s') }]);
              expect(
                (
                  await client.query(
                    "SELECT type FROM events WHERE session_id='s' AND type='interrupted'",
                  )
                ).rows,
              ).toHaveLength(1);
            } finally {
              client.release();
            }
          });
        },
        stageHost,
        stageData: async (_job, tree) => {
          expect(await readFile(join(tree, 'archives/record'), 'utf8')).toBe('retained');
        },
      };
      const verified = await new InstallerRestoreStaging(deps).verify(job, recoveryKey);
      expect(verified.deploymentId).toBe('deployment-fixture');
      const abandoned = await mkdtemp(join(deps.root, job.id, '.compact-'));
      await writeFile(join(abandoned, 'private'), 'interrupted');
      const resumed = new InstallerRestoreStaging(deps);
      await expect(
        resumed.stage(
          { ...job, verified: { ...verified, manifestHash: '0'.repeat(64) } },
          recoveryKey,
        ),
      ).rejects.toThrow('changed after verification');
      expect(stageHost).not.toHaveBeenCalled();
      await resumed.stage({ ...job, phase: 'staging', verified }, recoveryKey);
      expect(stageHost).toHaveBeenCalledOnce();
      await expect(readFile(join(abandoned, 'private'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await destination?.close();
      await admin.end();
      await rm(root, { recursive: true, force: true });
    }
  },
  120000,
);

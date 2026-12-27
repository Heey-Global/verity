import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createPostgresAuditLog } from './audit-log.js';
import { createAuditRecorder, type AuditRecorder } from './audit-recorder.js';
import { createProjectImageReferences } from './derived-image-references.js';
import {
  recordedDevcontainerBuild,
  recordedDevcontainerBuildImageIds,
} from './devcontainer-build-records.js';
import type { ProjectEgressLifecycle } from './project-egress-lifecycle.js';
import type { DevcontainerBuildSpawner, ProvisioningDirectory } from './provisioner.js';
import { createProvisioner, fakeDocker } from './provisioner.test-helper.js';
import type { ProjectRecord } from '@verity/store';
import type { BuildStorage, BuildStorageLease } from './build-storage.js';

/** This Server's one build slot, first come first served, like BuildStorage. */
function fifoBuildStorage() {
  const waiting: Array<() => void> = [];
  let held = false;
  const leases: Array<{ disposed: boolean }> = [];
  const admitInTurn = vi.fn(
    async (onQueued?: (ahead: number) => void): Promise<BuildStorageLease> => {
      if (held) {
        onQueued?.(waiting.length + 1);
        await new Promise<void>((resolve) => waiting.push(resolve));
      }
      held = true;
      const directory = mkdtempSync(join(tmpdir(), 'verity-build-lease-'));
      roots.push(directory);
      const state = { disposed: false };
      leases.push(state);
      return {
        directory,
        retainArtifacts: false,
        reserveBuild: () => undefined,
        run: async () => ({ stdout: '', stderr: '' }),
        dispose: () => {
          if (state.disposed) return;
          state.disposed = true;
          const next = waiting.shift();
          if (next) next();
          else held = false;
        },
      };
    },
  );
  return { storage: { admitInTurn } as unknown as BuildStorage, admitInTurn, leases };
}

let ctx: TestDb;
const roots: string[] = [];
beforeAll(async () => {
  ctx = await createTestDb();
});
afterEach(async () => {
  await truncateAll(ctx.db);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
afterAll(async () => ctx.close());

interface Internals {
  resolveOrBuildImage(
    project: ProjectRecord,
    dirs: ProvisioningDirectory,
    forceRebuild?: boolean,
  ): Promise<{
    imageRef: string;
    usesDevcontainerImage: boolean;
    assertSourceUnchanged?: () => Promise<void>;
    releaseSourceCheck?: () => void;
  }>;
}

function recorder(): AuditRecorder {
  return createAuditRecorder(createPostgresAuditLog(ctx.db), {
    server: async () => ({ release: 'test', generation: null }),
  });
}

/** A project with a `.devcontainer/` on a daemon whose derived tag resolves to
 *  whatever `tagTarget` currently says; every build moves it to a new image. */
async function fixture(
  options: {
    protectedBuild?: boolean;
    repo?: string;
    devcontainer?: object;
    buildStorage?: BuildStorage;
  } = {},
) {
  const { protectedBuild = true, repo = 'k8s' } = options;
  const root = mkdtempSync(join(tmpdir(), 'verity-devc-reuse-'));
  roots.push(root);
  const source = join(root, `heey-global-${repo}`);
  mkdirSync(join(source, '.devcontainer'), { recursive: true });
  writeFileSync(
    join(source, '.devcontainer', 'devcontainer.json'),
    JSON.stringify(options.devcontainer ?? { build: { dockerfile: 'Dockerfile' } }),
  );
  writeFileSync(join(source, '.devcontainer', 'Dockerfile'), 'FROM base:current\n');
  const id = randomUUID();
  await ctx.store.upsertProject({
    id,
    owner: 'heey-global',
    repo,
    containerName: `dev-heey-global-${repo}`,
    state: 'active',
    kind: 'local',
  });
  const state = { tagTarget: undefined as string | undefined, builds: 0 };
  const docker = fakeDocker({
    imageExists: async () => state.tagTarget !== undefined,
    inspectImageIdentity: async () =>
      state.tagTarget === undefined
        ? undefined
        : { id: state.tagTarget, sizeBytes: 8, repoDigests: [] },
  });
  const build = vi.fn<DevcontainerBuildSpawner>(async () => {
    state.builds += 1;
    state.tagTarget = `sha256:build-${String(state.builds)}`;
    return { stdout: '', stderr: '' };
  });
  const provisioner = createProvisioner({
    store: ctx.store,
    db: ctx.db,
    docker: docker.client,
    hostCloneRoot: root,
    defaultImageRef: 'base:current',
    devcontainerBuild: build,
    projectEgressEnabled: async () => protectedBuild,
    ...(protectedBuild
      ? {
          protectedDevcontainerBuild: build,
          projectEgress: { awaitReady: async () => {} } as ProjectEgressLifecycle,
        }
      : {}),
    dockerHostForBuild: 'unix:///var/run/docker.sock',
    devcontainerFeature: { ref: '/opt/toolkit', version: '1', identity: 'sha256:toolkit' },
    audit: recorder(),
    ...(options.buildStorage ? { buildStorage: options.buildStorage } : {}),
  });
  const internals = provisioner as unknown as Internals;
  const resolve = async (forceRebuild = false) => {
    const project = await ctx.store.getProject(id);
    return internals.resolveOrBuildImage(
      project!,
      { clonePath: source, containerName: `dev-heey-global-${repo}` },
      forceRebuild,
    );
  };
  return { id, build, state, resolve };
}

describe('protected devcontainer image reuse', () => {
  it('reuses the tag when it resolves to the image the Server recorded for this build', async () => {
    const f = await fixture();
    const first = await f.resolve();
    expect(f.build).toHaveBeenCalledOnce();
    const second = await f.resolve();
    expect(f.build).toHaveBeenCalledOnce();
    expect(second.imageRef).toBe(first.imageRef);
    expect(second.usesDevcontainerImage).toBe(true);
  });

  it('rebuilds when the tag resolves to an image the Server did not record', async () => {
    const f = await fixture();
    await f.resolve();
    // Anyone with daemon access can point the tag at another image.
    f.state.tagTarget = 'sha256:retagged';
    await f.resolve();
    expect(f.build).toHaveBeenCalledTimes(2);
  });

  it('rebuilds on a forced rebuild even when the record matches', async () => {
    const f = await fixture();
    await f.resolve();
    await f.resolve(true);
    expect(f.build).toHaveBeenCalledTimes(2);
    expect(f.build.mock.calls[1]![0]).toMatchObject({ noCache: true });
  });

  it("rebuilds when only another project's record names the tag and its image", async () => {
    const f = await fixture();
    // A failed build records the request but no image, and shows the derived tag.
    f.build.mockRejectedValueOnce(new Error('build failed'));
    await expect(f.resolve()).rejects.toThrow('build failed');
    const imageTag = f.build.mock.calls[0]![0].imageName;
    f.state.tagTarget = 'sha256:foreign-build';
    const audit = await recorder().beginBuild({
      projectId: randomUUID(),
      projectLabel: 'other/project',
      initiator: { kind: 'unknown' },
      imageTag,
      forceRebuild: false,
      commit: null,
      baseImageRef: null,
      configFingerprint: imageTag.split(':')[1]!,
      features: [],
    });
    await audit.succeeded({ imageId: 'sha256:foreign-build', sizeBytes: 8, baseImageDigest: null });
    await f.resolve();
    expect(f.build).toHaveBeenCalledTimes(2);
  });

  it('keeps rebuilding a devcontainer that reads bytes outside .devcontainer/', async () => {
    const f = await fixture({
      devcontainer: { build: { dockerfile: 'Dockerfile', context: '..' } },
    });
    await f.resolve();
    await f.resolve();
    expect(f.build).toHaveBeenCalledTimes(2);
  });

  it('leaves the unprotected tag cache as it was', async () => {
    const f = await fixture({ protectedBuild: false });
    await f.resolve();
    // Unprotected confined builds trust the tag; no record is consulted.
    f.state.tagTarget = 'sha256:retagged';
    await f.resolve();
    expect(f.build).toHaveBeenCalledOnce();
  });
});

describe('devcontainer build records', () => {
  it('match only the recorded project, tag, hash and image', async () => {
    const f = await fixture();
    await f.resolve();
    const imageTag = f.build.mock.calls[0]![0].imageName;
    const record = {
      projectId: f.id,
      imageTag,
      configFingerprint: imageTag.split(':')[1]!,
      imageId: 'sha256:build-1',
    };
    expect(await recordedDevcontainerBuild(ctx.db, record)).toBe(true);
    for (const change of [
      { projectId: randomUUID() },
      { imageTag: `${imageTag}0` },
      { configFingerprint: '000000000000' },
      { imageId: 'sha256:build-2' },
    ]) {
      expect(await recordedDevcontainerBuild(ctx.db, { ...record, ...change })).toBe(false);
    }
    expect([...(await recordedDevcontainerBuildImageIds(ctx.db))]).toEqual(['sha256:build-1']);
    // The collector's snapshot carries the same proof.
    const snapshot = await createProjectImageReferences(ctx.db).withSnapshot(async (s) => s);
    expect([...(snapshot.builtImageIds ?? [])]).toEqual(['sha256:build-1']);
  });
});

describe('devcontainer builds that wait for the build slot', () => {
  it('reuses the image a build ahead of it in the queue just produced', async () => {
    const queue = fifoBuildStorage();
    const f = await fixture({ buildStorage: queue.storage });
    let finishFirst!: () => void;
    f.build.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finishFirst = resolve));
      f.state.builds += 1;
      f.state.tagTarget = `sha256:build-${String(f.state.builds)}`;
      return { stdout: '', stderr: '' };
    });
    // The project's own replacement and a personal sandbox of the same project
    // both find no image and queue for the one slot.
    const first = f.resolve();
    await vi.waitFor(() => expect(f.build).toHaveBeenCalledOnce());
    const second = f.resolve();
    await vi.waitFor(() => expect(queue.admitInTurn).toHaveBeenCalledTimes(2));
    finishFirst();
    // The first keeps the slot until its replacement has checked its sources.
    const built = await first;
    built.releaseSourceCheck!();
    const reused = await second;
    // Before, the second one built the same tag again after its wait.
    expect(f.build).toHaveBeenCalledOnce();
    expect(reused.imageRef).toBe(built.imageRef);
  });

  it("runs a fresh build's source checks on its own slot, then gives it back", async () => {
    const queue = fifoBuildStorage();
    const f = await fixture({ buildStorage: queue.storage });
    const image = await f.resolve();
    expect(queue.admitInTurn).toHaveBeenCalledOnce();
    expect(queue.leases[0]!.disposed).toBe(false);
    await image.assertSourceUnchanged!();
    await image.assertSourceUnchanged!();
    // Each check used to queue again behind every other project's build.
    expect(queue.admitInTurn).toHaveBeenCalledOnce();
    image.releaseSourceCheck!();
    expect(queue.leases[0]!.disposed).toBe(true);
  });
});

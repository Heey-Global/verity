import { storageRefusedTurnRepair } from './sandbox-storage-retry.js';
import { withPreviewProjectMutation } from './preview-project-mutation.js';
import { PROJECT_IMAGE_REBUILDING_WARNING } from '@verity/events';
import { sandboxSleepCompatibilityFingerprint, type ProvisionerOptions } from './provisioner.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import type { ProjectRecord } from '@verity/store';
import { BuildStorage } from './build-storage.js';
import { DockerError, type ContainerInspect } from './docker.js';
import {
  createProvisioner,
  defaultProjectRelay,
  fakeDocker,
  fakeGit,
} from './provisioner.test-helper.js';
import type { ProjectActivityReason } from './project-idle-sleep.js';
import {
  CONTAINER_GENERATION_LABEL,
  IMAGE_UPDATE_RECREATE_LIMIT,
  PROJECT_ID_LABEL,
} from './project-relay-migration.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await truncateAll(ctx.db);
});

type Internals = {
  classifyProjectSandbox: (
    project: ProjectRecord,
  ) => Promise<{ classification: 'migrated'; envDriftOnly: boolean }>;
  devcontainerWarningForProject: () => Promise<null>;
  resolveOrBuildImage: () => Promise<{ imageRef: string; usesDevcontainerImage: boolean }>;
  resolveRelayClaudeGateway: () => void;
  ensureSandboxRuntime: () => Promise<void>;
  runContainerPhase: () => Promise<ProjectRecord>;
};
async function fixture(hour = 3, minute = 0, extra: Partial<ProvisionerOptions> = {}) {
  let now = new Date(2026, 10, 16, hour, minute).getTime();
  const project = await ctx.store.upsertProject({
    id: 'p',
    kind: 'local',
    owner: 'example',
    repo: 'site',
    containerName: 'dev-p',
    state: 'active',
  });
  const { client, calls } = fakeDocker({
    inspectContainer: vi.fn(async () => ({
      id: 'old',
      running: true,
      labels: { [PROJECT_ID_LABEL]: 'p', [CONTAINER_GENERATION_LABEL]: 'generation-1' },
    })),
  });
  const provisioner = createProvisioner({
    store: ctx.store,
    db: ctx.db,
    docker: client,
    git: fakeGit([]).runner,
    projectTokenMint: async () => 'token',
    defaultImageRef: 'target',
    hostCloneRoot: '/work/fixture',
    isDirectory: () => false,
    now: () => now,
    ...extra,
  });
  const internals = provisioner as unknown as Internals;
  vi.spyOn(internals, 'classifyProjectSandbox').mockResolvedValue({
    classification: 'migrated',
    envDriftOnly: false,
  });
  vi.spyOn(internals, 'devcontainerWarningForProject').mockResolvedValue(null);
  vi.spyOn(internals, 'resolveOrBuildImage').mockResolvedValue({
    imageRef: 'target',
    usesDevcontainerImage: false,
  });
  vi.spyOn(internals, 'resolveRelayClaudeGateway').mockImplementation(() => undefined);
  vi.spyOn(internals, 'ensureSandboxRuntime').mockResolvedValue(undefined);
  vi.spyOn(internals, 'runContainerPhase').mockResolvedValue(project);
  return {
    project,
    provisioner,
    internals,
    client,
    calls,
    setTime: (hour: number, minute = 0) => {
      now = new Date(2026, 10, 16, hour, minute).getTime();
    },
  };
}

async function sleepingFixture(extra: Partial<ProvisionerOptions> = {}) {
  const relay = defaultProjectRelay();
  const sleep = vi.fn(async () => {});
  relay.sleep = sleep;
  const f = await fixture(12, 0, { projectRelay: relay, ...extra });
  f.client.removeStoppedContainer = vi.fn(async () => {});
  const retained = {
    id: 'old',
    image: 'old-image',
    running: false,
    labels: { [PROJECT_ID_LABEL]: 'p', [CONTAINER_GENERATION_LABEL]: 'generation-1' },
  };
  let inspect = retained;
  const inspectContainer = vi
    .spyOn(f.client, 'inspectContainer')
    .mockImplementation(async () => inspect);
  const stopContainer = vi.spyOn(f.client, 'stopContainer');
  const stop = stopContainer.getMockImplementation()!;
  stopContainer.mockImplementation(async (id) => {
    await stop(id);
    inspect = { ...inspect, running: false };
  });
  const sleepingSince = new Date(2020, 10, 15, 20, 0);
  const project = (await ctx.store.updateProjectSleepState('p', 'sleeping', {
    sleepCompatibilityFingerprint: sandboxSleepCompatibilityFingerprint(retained),
    sleepingSince,
    wakeStartedAt: null,
  }))!;
  const build = vi.mocked(f.internals.runContainerPhase);
  build.mockImplementation(async () => {
    inspect = {
      id: 'new',
      image: 'target',
      running: true,
      labels: { [PROJECT_ID_LABEL]: 'p', [CONTAINER_GENERATION_LABEL]: 'generation-2' },
    };
    return (await ctx.store.updateProjectState('p', 'active'))!;
  });
  f.provisioner.attachProjectBusyProbe(async () => []);
  return {
    ...f,
    build,
    project,
    relay,
    sleep,
    inspectContainer,
    removeContainer: vi.spyOn(f.client, 'removeContainer'),
    startContainer: vi.spyOn(f.client, 'startContainer'),
    inspect: () => inspect,
    reconcile: async (updateAvailable?: ReadonlySet<string>) =>
      f.provisioner.reconcileRelays(
        [(await ctx.store.getProject('p'))!],
        updateAvailable === undefined ? {} : { updateAvailable },
      ),
  };
}

describe('sleeping sandbox image updates', () => {
  it('updates only on confirmed image drift and returns the replacement generation to sleep', async () => {
    const f = await sleepingFixture();
    await ctx.store.sandboxUpdateState.set('p', {
      since: 1,
      reportedAt: 1,
      reasons: ['preview'],
    });

    await f.reconcile();
    await f.reconcile(new Set());
    expect(f.build).not.toHaveBeenCalled();
    expect(f.inspect()).toMatchObject({ id: 'old', running: false });

    f.provisioner.attachProjectBusyProbe(async () => ['dev_server', 'preview']);
    await f.reconcile(new Set(['p']));
    expect(f.build).toHaveBeenCalledOnce();
    expect(f.sleep).toHaveBeenCalledOnce();
    expect(f.inspect()).toMatchObject({ id: 'new', image: 'target', running: false });
    expect(await ctx.store.getProject('p')).toMatchObject({
      state: 'sleeping',
      sleepCompatibilityFingerprint: sandboxSleepCompatibilityFingerprint(f.inspect()),
    });
    expect((await ctx.store.sandboxUpdateState.list()).get('p')?.reasons ?? []).toEqual([]);
  });

  it('does not replace a sleeping generation when the fresh drift check no longer confirms it', async () => {
    const f = await sleepingFixture();
    await f.provisioner.reconcileRelays([f.project], {
      updateAvailable: new Set(['p']),
      confirmImageUpdate: async () => false,
    });
    expect(f.build).not.toHaveBeenCalled();
    expect(await ctx.store.sandboxRepairIntents.list()).toEqual([]);
  });

  it('reports an unresolved update when a sleeping sandbox exhausts its replacement budget', async () => {
    const f = await sleepingFixture();
    for (let attempt = 0; attempt <= IMAGE_UPDATE_RECREATE_LIMIT; attempt++)
      await f.reconcile(new Set(['p']));
    expect(f.build).toHaveBeenCalledTimes(IMAGE_UPDATE_RECREATE_LIMIT);
    expect(f.provisioner.unrepairedSandboxes().has('p')).toBe(true);
    await f.reconcile(new Set());
    expect(f.provisioner.unrepairedSandboxes().has('p')).toBe(true);
  });

  it('keeps an activated replacement if the subsequent sleep inspection fails', async () => {
    const f = await sleepingFixture();
    const build = f.build.getMockImplementation()!;
    f.build.mockImplementationOnce(async () => {
      const updated = await build();
      f.inspectContainer.mockRejectedValueOnce(new Error('sleep inspection failed'));
      return updated;
    });

    await expect(f.reconcile(new Set(['p']))).rejects.toThrow();
    expect(await ctx.store.getProject('p')).toMatchObject({ state: 'active' });
    expect(await ctx.store.sandboxRepairIntents.list()).toEqual([]);
    await f.reconcile(new Set());
    expect(f.build).toHaveBeenCalledOnce();
  });

  it('retains the retry when the replacement fails during sleep cleanup', async () => {
    const f = await sleepingFixture();
    f.sleep.mockRejectedValueOnce(new Error('relay revocation failed'));
    await expect(f.reconcile(new Set(['p']))).rejects.toThrow();
    expect(await ctx.store.getProject('p')).toMatchObject({
      state: 'failed',
      provisionError: expect.stringContaining('project sleep failed'),
    });
    expect(await ctx.store.sandboxRepairIntents.list()).toEqual([
      expect.objectContaining({ status: 'waiting', returnToSleep: true }),
    ]);
  });

  it('lets a wake requested during replacement use the new running generation', async () => {
    const f = await sleepingFixture();
    let entered!: () => void;
    let finishReplacement!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const finishReplacementPromise = new Promise<void>((resolve) => {
      finishReplacement = resolve;
    });
    const build = f.build.getMockImplementation()!;
    f.build.mockImplementationOnce(async () => {
      await ctx.store.updateProjectState('p', 'container_starting');
      entered();
      await finishReplacementPromise;
      return build();
    });

    const updating = f.reconcile(new Set(['p']));
    await Promise.race([
      enteredPromise,
      updating.then(() => {
        throw new Error('Reconciler returned without attempting replacement');
      }),
    ]);
    const waking = f.provisioner.ensureProjectSandboxAwake('p');
    const woke = expect(waking).resolves.toMatchObject({ state: 'active' });
    try {
      expect(await ctx.store.getProject('p')).toMatchObject({ state: 'container_starting' });
    } finally {
      finishReplacement();
    }
    await Promise.all([updating, woke]);
    expect(f.sleep).not.toHaveBeenCalled();
    expect(f.inspect()).toMatchObject({ id: 'new', image: 'target', running: true });
  });

  it('lets a concurrent scan own its wake after the updated sandbox returns to sleep', async () => {
    const f = await sleepingFixture();
    let entered!: () => void;
    let finish!: () => void;
    const enteredReplacement = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const finishReplacement = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const build = f.build.getMockImplementation()!;
    f.build.mockImplementationOnce(async () => {
      entered();
      await finishReplacement;
      return build();
    });
    const wake = vi.spyOn(f.provisioner, 'wakeProject').mockImplementationOnce(async () => {
      expect(f.inspect()).toMatchObject({ id: 'new', running: false });
      return (await ctx.store.updateProjectState('p', 'active'))!;
    });
    const updating = f.reconcile(new Set(['p']));
    await Promise.race([
      enteredReplacement,
      updating.then(() => {
        throw new Error('Reconciler returned without attempting replacement');
      }),
    ]);
    const scan = f.provisioner.wakeProjectForScan('p');
    expect(wake).not.toHaveBeenCalled();
    finish();
    const [, scanned] = await Promise.all([updating, scan]);
    expect(f.sleep).toHaveBeenCalledOnce();
    expect(scanned).toMatchObject({ owned: true, project: { state: 'active' } });
  });

  it('restores a parked source without waking it when the replacement fails to start', async () => {
    const f = await sleepingFixture();
    const retained = f.inspect();
    let live: ContainerInspect | undefined = retained;
    const reactivate = vi.fn();
    const renameContainer = vi.fn(async (_id: string, name: string) => {
      live = name === 'dev-p' ? retained : undefined;
    });
    f.relay.reactivate = reactivate;
    f.client.renameContainer = renameContainer;
    f.inspectContainer.mockImplementation(async (id) => {
      if (id === retained.id) return retained;
      if (live) return live;
      throw new DockerError({ kind: 'container_not_found', id });
    });
    f.build.mockImplementationOnce(async () => {
      expect(live).toBeUndefined();
      await ctx.store.updateProjectState('p', 'container_starting');
      live = {
        id: 'failed-replacement',
        image: 'target',
        running: false,
        labels: { [PROJECT_ID_LABEL]: 'p', [CONTAINER_GENERATION_LABEL]: 'generation-2' },
      };
      throw new Error('replacement failed to start');
    });

    await expect(f.reconcile(new Set(['p']))).rejects.toMatchObject({
      errors: [
        expect.objectContaining({
          message: expect.stringContaining('replacement failed to start'),
        }),
      ],
    });
    expect(renameContainer).toHaveBeenNthCalledWith(
      1,
      retained.id,
      'dev-p--retained-sleeping-generation-1',
    );
    expect(f.removeContainer).toHaveBeenCalledExactlyOnceWith('failed-replacement');
    expect(renameContainer).toHaveBeenNthCalledWith(2, retained.id, 'dev-p');
    expect(f.startContainer).not.toHaveBeenCalled();
    expect(reactivate).not.toHaveBeenCalled();
    expect(live).toEqual(retained);
    expect(await ctx.store.getProject('p')).toMatchObject({
      state: 'sleeping',
      sleepCompatibilityFingerprint: f.project.sleepCompatibilityFingerprint,
      sleepingSince: f.project.sleepingSince,
    });
    expect(await ctx.store.sandboxRepairIntents.list()).toEqual([
      expect.objectContaining({
        projectId: 'p',
        status: 'waiting',
        sourceGeneration: 'generation-1',
        failures: 1,
        sleepFingerprint: f.project.sleepCompatibilityFingerprint,
        lastFailureMessage: expect.stringContaining('replacement failed to start'),
      }),
    ]);
  });

  it('preserves sleep metadata if Docker refuses to remove the stopped source', async () => {
    const f = await sleepingFixture();
    f.client.removeStoppedContainer = vi.fn(async () => {
      throw new Error('removal refused');
    });
    await expect(f.reconcile(new Set(['p']))).rejects.toThrow();
    expect(f.build).not.toHaveBeenCalled();
    expect(await ctx.store.getProject('p')).toMatchObject({
      state: 'sleeping',
      sleepingSince: f.project.sleepingSince,
      sleepCompatibilityFingerprint: f.project.sleepCompatibilityFingerprint,
    });
  });

  it('returns a remove-first replacement to sleep after retrying a failed start', async () => {
    let target = 'target';
    const f = await sleepingFixture({ defaultImageRef: async () => target });
    f.provisioner.attachProjectBusyProbe(async () => ['dev_server', 'preview']);
    f.build.mockRejectedValueOnce(new Error('replacement failed'));
    await expect(f.reconcile(new Set(['p']))).rejects.toThrow();
    expect(await ctx.store.sandboxRepairIntents.list()).toEqual([
      expect.objectContaining({ status: 'waiting', returnToSleep: true }),
    ]);

    const inspect = f.inspectContainer.getMockImplementation()!;
    const build = f.build.getMockImplementation()!;
    f.inspectContainer.mockImplementation(async (id) => {
      throw new DockerError({ kind: 'container_not_found', id });
    });
    f.build.mockImplementationOnce(async () => {
      expect(await ctx.store.sandboxRepairIntents.list()).toEqual([
        expect.objectContaining({ targetImageRef: 'next-target', returnToSleep: true }),
      ]);
      f.inspectContainer.mockImplementation(inspect);
      return build();
    });
    target = 'next-target';
    f.setTime(13);
    await f.reconcile(new Set());
    expect(f.inspect()).toMatchObject({ id: 'new', running: false });
    expect(await ctx.store.getProject('p')).toMatchObject({
      state: 'sleeping',
      sleepingSince: f.project.sleepingSince,
    });
  });

  it('recovers an interrupted replacement if the configured image changed before restart', async () => {
    const f = await sleepingFixture();
    await ctx.store.sandboxRepairIntents.record(
      {
        ...storageRefusedTurnRepair({
          projectId: 'p',
          sourceGeneration: 'generation-1',
          targetImageRef: 'target',
          failures: 1,
          now: 0,
          error: 'interrupted',
        }),
        returnToSleep: true,
        ...(f.project.sleepingSince ? { sleepingSince: f.project.sleepingSince } : {}),
      },
      f.project.stateChangedAt,
    );
    await ctx.store.updateProjectState('p', 'container_starting');
    await ctx.db
      .updateTable('projects')
      .set({ image_override_ref: 'next-target' })
      .where('id', '=', 'p')
      .execute();
    const inspect = f.inspectContainer.getMockImplementation()!;
    const build = f.build.getMockImplementation()!;
    f.inspectContainer.mockImplementation(async (id) => {
      throw new DockerError({ kind: 'container_not_found', id });
    });
    f.build.mockImplementationOnce(async () => {
      f.inspectContainer.mockImplementation(inspect);
      return build();
    });

    await f.reconcile(new Set());
    expect(f.build).toHaveBeenCalledOnce();
    expect(await ctx.store.getProject('p')).toMatchObject({
      state: 'sleeping',
      sleepingSince: f.project.sleepingSince,
    });
  });

  it('preserves the update journal while interrupted sleep is being recovered', async () => {
    const f = await sleepingFixture();
    await ctx.store.sandboxRepairIntents.record(
      {
        version: 1,
        projectId: 'p',
        attemptId: 'interrupted-sleep',
        status: 'running',
        sourceGeneration: 'generation-1',
        targetImageRef: 'target',
        failures: 0,
        retryAt: new Date(0),
        storageRefused: false,
        lastFailureAt: new Date(0),
        lastFailureMessage: '',
        returnToSleep: true,
      },
      f.project.stateChangedAt,
    );
    await ctx.store.updateProjectSleepState('p', 'sleeping_starting', {
      sleepCompatibilityFingerprint: f.project.sleepCompatibilityFingerprint ?? null,
      sleepingSince: f.project.sleepingSince ?? null,
      wakeStartedAt: null,
      preserveSandboxRepairIntent: true,
    });

    await f.reconcile(new Set());
    expect(await ctx.store.sandboxRepairIntents.list()).toEqual([
      expect.objectContaining({ attemptId: 'interrupted-sleep', returnToSleep: true }),
    ]);
  });

  it('leaves an activated replacement to the normal idle policy after restart', async () => {
    const f = await sleepingFixture();
    await ctx.store.updateProjectState('p', 'active');
    await ctx.store.sandboxRepairIntents.record({
      version: 1,
      projectId: 'p',
      attemptId: 'activated-before-restart',
      status: 'running',
      sourceGeneration: 'generation-1',
      targetImageRef: 'target',
      failures: 0,
      retryAt: new Date(0),
      storageRefused: false,
      lastFailureAt: new Date(0),
      lastFailureMessage: '',
      returnToSleep: true,
    });
    f.inspectContainer.mockResolvedValue({
      ...f.inspect(),
      running: true,
      labels: {
        [PROJECT_ID_LABEL]: 'p',
        [CONTAINER_GENERATION_LABEL]: 'generation-2',
        'verity.sandbox-repair-attempt': 'activated-before-restart',
      },
    });

    await f.reconcile(new Set());
    expect(f.build).not.toHaveBeenCalled();
    expect(f.sleep).not.toHaveBeenCalled();
    expect(await ctx.store.sandboxRepairIntents.list()).toEqual([]);
  });

  it('does not spend a repair attempt when a live turn holds the lifecycle barrier', async () => {
    const f = await sleepingFixture();
    f.provisioner.attachProjectBusyProbe(async () => ['turn']);
    await expect(f.reconcile(new Set(['p']))).rejects.toThrow();
    expect(await ctx.store.sandboxRepairIntents.list()).toEqual([]);
    expect(f.provisioner.sandboxRepairLastFailures().has('p')).toBe(false);

    f.provisioner.attachProjectBusyProbe(async () => []);
    await f.reconcile(new Set(['p']));
    expect(f.build).toHaveBeenCalledOnce();
  });

  it('preserves the retained container when preparation fails and retries the confirmed update', async () => {
    const f = await sleepingFixture();
    vi.mocked(f.internals.resolveOrBuildImage).mockRejectedValueOnce(
      new Error('image unavailable'),
    );

    await expect(f.reconcile(new Set(['p']))).rejects.toMatchObject({
      errors: [expect.objectContaining({ message: expect.stringContaining('image unavailable') })],
    });
    expect(f.build).not.toHaveBeenCalled();
    expect(f.removeContainer).not.toHaveBeenCalled();
    expect(f.inspect()).toMatchObject({ id: 'old', running: false });
    expect(await ctx.store.getProject('p')).toMatchObject({
      state: 'sleeping',
      sleepCompatibilityFingerprint: f.project.sleepCompatibilityFingerprint,
    });
    expect(f.provisioner.sandboxRepairLastFailures().get('p')?.message).toContain(
      'image unavailable',
    );

    await f.reconcile(new Set());
    expect(await ctx.store.sandboxRepairIntents.list()).toEqual([
      expect.objectContaining({ status: 'waiting', failures: 1 }),
    ]);
    expect(f.provisioner.sandboxRepairLastFailures().get('p')?.message).toContain(
      'image unavailable',
    );

    f.inspectContainer.mockRejectedValueOnce(new Error('inspection unavailable'));
    await expect(f.reconcile(new Set(['p']))).rejects.toThrow();
    f.setTime(13);
    vi.mocked(f.internals.resolveOrBuildImage).mockRejectedValueOnce(
      new Error('still unavailable'),
    );
    await expect(f.reconcile(new Set(['p']))).rejects.toThrow();
    expect(await ctx.store.sandboxRepairIntents.list()).toEqual([
      expect.objectContaining({ status: 'waiting', failures: 2 }),
    ]);

    f.setTime(14);
    await f.reconcile(new Set(['p']));
    expect(f.build).toHaveBeenCalledOnce();
    expect(f.inspect()).toMatchObject({ id: 'new', running: false });
    expect(f.provisioner.sandboxRepairLastFailures().has('p')).toBe(false);
  });
});

describe('sandbox image update arbitration', () => {
  it.each([
    [2, 59, false],
    [3, 0, true],
    [4, 59, true],
    [5, 0, false],
  ])('dispatches at local %i:%i only within window', async (hour, minute, expected) => {
    const f = await fixture(hour, minute);
    f.provisioner.attachProjectBusyProbe(async () => ['dev_server', 'preview']);
    const recreate = vi.spyOn(f.provisioner, 'recreateContainer').mockResolvedValue(f.project);
    await f.provisioner.reconcileRelays([f.project], { updateAvailable: new Set(['p']) });
    expect(recreate.mock.calls.length).toBe(expected ? 1 : 0);
    if (expected)
      expect(recreate).toHaveBeenCalledWith(
        'p',
        expect.objectContaining({ interruptServices: true }),
      );
  });

  it.each(['turn', 'unknown'] as const)(
    'keeps old container when final activity changes to %s',
    async (reason) => {
      const f = await fixture();
      let reasons: ProjectActivityReason[] = ['dev_server'];
      f.provisioner.attachProjectBusyProbe(async () => reasons);
      vi.spyOn(f.internals, 'resolveOrBuildImage').mockImplementation(async () => {
        reasons = [reason];
        return { imageRef: 'target', usesDevcontainerImage: false };
      });
      await expect(
        f.provisioner.recreateContainer('p', {
          interruptServices: true,
          initiator: { kind: 'system', trigger: 'sandbox_reconcile' },
        }),
      ).rejects.toThrow('busy');
      expect(
        f.calls.filter(
          (call) => call.method === 'stopContainer' || call.method === 'removeContainer',
        ),
      ).toEqual([]);
    },
  );

  it('keeps old container when preparation finishes after the window closes', async () => {
    const f = await fixture(4, 59);
    f.provisioner.attachProjectBusyProbe(async () => ['preview']);
    vi.spyOn(f.internals, 'resolveOrBuildImage').mockImplementation(async () => {
      f.setTime(5);
      return { imageRef: 'target', usesDevcontainerImage: false };
    });
    await expect(
      f.provisioner.recreateContainer('p', {
        interruptServices: true,
        initiator: { kind: 'system', trigger: 'sandbox_reconcile' },
      }),
    ).rejects.toThrow('busy');
    expect(
      f.calls.filter(
        (call) => call.method === 'stopContainer' || call.method === 'removeContainer',
      ),
    ).toEqual([]);
  });

  it('allows an explicitly requested daytime service interruption', async () => {
    const f = await fixture(12);
    f.provisioner.attachProjectBusyProbe(async () => ['preview']);
    await f.provisioner.recreateContainer('p', {
      interruptServices: true,
      initiator: { kind: 'user', userId: 'person' },
    });
    expect(f.calls.some((call) => call.method === 'removeContainer')).toBe(true);
  });
});

it('persists turn repair storage refusal and skips another build until its backoff expires', async () => {
  const f = await fixture(12);
  f.provisioner.attachProjectBusyProbe(async () => []);
  const root = mkdtempSync(join(tmpdir(), 'turn-capacity-'));
  try {
    const storage = new BuildStorage(
      join(root, 'owned'),
      join(root, 'storage.json'),
      { estimateBytes: 8 * 1024 ** 3, reserveBytes: 2 * 1024 ** 3, reserveInodes: 1 },
      () => ({ availableBytes: 0, freeInodes: 1_000_000 }),
    );
    let refusal: unknown;
    try {
      storage.admit().dispose();
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(Error);
    const recreate = vi
      .spyOn(f.provisioner, 'recreateContainer')
      .mockRejectedValue(new Error('replacement image preparation failed', { cause: refusal }));
    await expect(
      f.provisioner.repairSandboxForTurn('p', 'session', undefined, {
        requireFreshAgentGatewayIdentity: true,
      }),
    ).resolves.toBe(true);
    expect((await ctx.store.sandboxRepairIntents.list())[0]).toMatchObject({
      storageRefused: true,
      status: 'waiting',
      sourceGeneration: 'generation-1',
    });
    const intent = (await ctx.store.sandboxRepairIntents.list())[0];
    await f.provisioner.reconcileRelays([f.project], { updateAvailable: new Set() });
    expect((await ctx.store.sandboxRepairIntents.list())[0]).toEqual(intent);
    await expect(
      f.provisioner.repairSandboxForTurn('p', 'session', undefined, {
        requireFreshAgentGatewayIdentity: true,
      }),
    ).resolves.toBe(true);
    expect(recreate).toHaveBeenCalledTimes(1);
    // A restarted reconciler must retain the owed identity refresh too.
    const restored = await fixture(12);
    restored.provisioner.attachProjectBusyProbe(async () => []);
    const restoredRecreate = vi.spyOn(restored.provisioner, 'recreateContainer');
    await restored.provisioner.reconcileRelays([restored.project], { updateAvailable: new Set() });
    expect((await ctx.store.sandboxRepairIntents.list())[0]).toEqual(intent);
    await restored.provisioner.repairSandboxForTurn('p', 'session', undefined, {
      requireFreshAgentGatewayIdentity: true,
    });
    expect(restoredRecreate).not.toHaveBeenCalled();
    f.setTime(12, 1);
    await f.provisioner.repairSandboxForTurn('p', 'session', undefined, {
      requireFreshAgentGatewayIdentity: true,
    });
    expect(recreate).toHaveBeenCalledTimes(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('persists recovery before retiring the old generation and records a failed replacement', async () => {
  const check = vi.fn(async () => ({ state: 'ready' as const, detail: 'ready' }));
  const f = await fixture(12, 0, { sandboxUpdateRecovery: { capture: async () => check } });
  f.provisioner.attachProjectBusyProbe(async () => []);
  let persistedBeforeStop = false;
  vi.spyOn(f.client, 'stopContainer').mockImplementation(async () => {
    persistedBeforeStop =
      (await ctx.store.sandboxUpdateState.list()).get('p')?.recovery?.state === 'checking';
  });
  vi.spyOn(f.internals, 'runContainerPhase').mockRejectedValue(new Error('replacement failed'));
  await expect(f.provisioner.recreateContainer('p')).rejects.toThrow('replacement failed');
  expect(persistedBeforeStop).toBe(true);
  expect((await ctx.store.sandboxUpdateState.list()).get('p')?.recovery?.state).toBe('failed');
  expect(check).not.toHaveBeenCalled();
});

it('restores the previous project status when recovery capture fails after a forced image rebuild', async () => {
  const capture = vi.fn(async () => {
    expect((await ctx.store.getProject('p'))?.provisionWarning).toBe(
      PROJECT_IMAGE_REBUILDING_WARNING,
    );
    throw new Error('recovery capture timed out');
  });
  const f = await fixture(12, 0, { sandboxUpdateRecovery: { capture } });
  await ctx.store.updateProjectState('p', 'active', null, 'Previous warning');
  f.provisioner.attachProjectBusyProbe(async () => []);
  await expect(f.provisioner.recreateContainer('p', { forceRebuild: true })).rejects.toThrow(
    'recovery capture timed out',
  );
  expect(capture).toHaveBeenCalledExactlyOnceWith('p');
  expect(f.internals.resolveOrBuildImage).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    true,
    undefined,
  );
  expect(await ctx.store.getProject('p')).toMatchObject({
    state: 'active',
    provisionError: null,
    provisionWarning: 'Previous warning',
  });
  expect(f.internals.runContainerPhase).not.toHaveBeenCalled();
  expect(
    f.calls.some((call) => call.method === 'stopContainer' || call.method === 'removeContainer'),
  ).toBe(false);
  expect(f.provisioner.isProjectProvisioning('p')).toBe(false);
});

it('keeps the durable waiting clock through failed update discovery until a confirmed empty result', async () => {
  const f = await fixture(12);
  f.provisioner.attachProjectBusyProbe(async () => ['dev_server']);
  const recreate = vi.spyOn(f.provisioner, 'recreateContainer').mockResolvedValue(f.project);
  await f.provisioner.reconcileRelays([f.project], { updateAvailable: new Set(['p']) });
  const initial = (await ctx.store.sandboxUpdateState.list()).get('p');
  expect(initial?.reasons).toEqual(['dev_server']);
  await f.provisioner.reconcileRelays([f.project], {});
  expect((await ctx.store.sandboxUpdateState.list()).get('p')).toEqual(initial);
  expect(f.provisioner.sandboxUpdateStates().get('p')).toEqual(initial);
  await f.provisioner.reconcileRelays([f.project], { updateAvailable: new Set() });
  expect((await ctx.store.sandboxUpdateState.list()).has('p')).toBe(false);
  expect(f.provisioner.sandboxUpdateStates().has('p')).toBe(false);
  expect(recreate).not.toHaveBeenCalled();
});

it('keeps an offered update wait through repeated classification failures until discovery clears it', async () => {
  const f = await fixture(12);
  f.provisioner.attachProjectBusyProbe(async () => ['dev_server']);
  await f.provisioner.reconcileRelays([f.project], { updateAvailable: new Set(['p']) });
  const initial = (await ctx.store.sandboxUpdateState.list()).get('p');
  expect(initial?.reasons).toEqual(['dev_server']);
  vi.mocked(f.internals.classifyProjectSandbox).mockRejectedValue(new Error('inspect failed'));
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(
      f.provisioner.reconcileRelays([f.project], { updateAvailable: new Set(['p']) }),
    ).rejects.toThrow();
    expect((await ctx.store.sandboxUpdateState.list()).get('p')).toEqual(initial);
    expect(f.provisioner.sandboxUpdateStates().get('p')).toEqual(initial);
  }
  await expect(
    f.provisioner.reconcileRelays([f.project], { updateAvailable: new Set() }),
  ).rejects.toThrow();
  expect((await ctx.store.sandboxUpdateState.list()).has('p')).toBe(false);
  expect(f.provisioner.sandboxUpdateStates().has('p')).toBe(false);
});

it.each(['sleeping', 'absent'] as const)(
  'clears a wait when lifecycle becomes %s despite failed update discovery',
  async (state) => {
    const f = await fixture(12);
    f.provisioner.attachProjectBusyProbe(async () => ['preview']);
    await f.provisioner.reconcileRelays([f.project], { updateAvailable: new Set(['p']) });
    expect((await ctx.store.sandboxUpdateState.list()).has('p')).toBe(true);
    await ctx.store.updateProjectState('p', state);
    await f.provisioner.reconcileRelays([{ ...f.project, state }], {});
    expect((await ctx.store.sandboxUpdateState.list()).has('p')).toBe(false);
  },
);

it('prepares outside the mutation fence, captures before retirement and checks after release', async () => {
  const events: string[] = [];
  const f = await fixture(12, 0, {
    sandboxUpdateRecovery: {
      prepare: async () => {
        events.push('prepare');
      },
      capture: async () => {
        expect(events).toEqual(['prepare', 'fenced']);
        events.push('capture');
        return async () => {
          expect(events).toEqual(['prepare', 'fenced', 'capture', 'retire', 'released']);
          return { state: 'ready', detail: 'ready' };
        };
      },
    },
    withContainerReplace: async (_project, replace, beforeRetire) => {
      events.push('fenced');
      try {
        await beforeRetire?.();
        events.push('retire');
        return await replace();
      } finally {
        events.push('released');
      }
    },
  });
  f.provisioner.attachProjectBusyProbe(async () => []);
  await f.provisioner.recreateContainer('p');
  expect((await ctx.store.sandboxUpdateState.list()).get('p')?.recovery?.state).toBe('ready');
});

it.each([false, true])(
  'refuses a legacy replacement hook without preflight (recovery: %s)',
  async (recovery) => {
    const capture = vi.fn(async () => async () => ({ state: 'ready' as const, detail: 'ready' }));
    const f = await fixture(12, 0, {
      ...(recovery ? { sandboxUpdateRecovery: { capture } } : {}),
      withContainerReplace: async (_project, replace) => replace(),
    });
    f.provisioner.attachProjectBusyProbe(async () => []);
    await expect(f.provisioner.recreateContainer('p')).rejects.toThrow(
      'Replacement requires service capture and preflight',
    );
    expect(capture).not.toHaveBeenCalled();
    expect(
      f.calls.some((call) => call.method === 'stopContainer' || call.method === 'removeContainer'),
    ).toBe(false);
  },
);

it.each(['turn', 'unknown', 'window'] as const)(
  'refuses late %s before the actual preview mutation hook retires either connector set',
  async (change) => {
    let reasons: ProjectActivityReason[] = ['preview'];
    const retireLocal = vi.fn(async () => {
      reasons = [];
    });
    const retirePublic = vi.fn(async () => {
      reasons = [];
    });
    const releaseLocal = vi.fn();
    const releasePublic = vi.fn();
    const f = await fixture(4, 59, {
      sandboxUpdateRecovery: {
        capture: async () => {
          if (change === 'window') f.setTime(5);
          else reasons = [change];
          return async () => ({ state: 'ready', detail: 'ready' });
        },
      },
      withContainerReplace: (project, replace, beforeRetire) =>
        withPreviewProjectMutation(
          project.id,
          replace,
          {
            local: { beginSessionMove: async () => releaseLocal, retireProjectShares: retireLocal },
            public: {
              beginSessionMove: async () => releasePublic,
              retireProjectShares: retirePublic,
            },
          },
          beforeRetire,
        ),
    });
    f.provisioner.attachProjectBusyProbe(async () => reasons);
    await expect(
      f.provisioner.recreateContainer('p', {
        interruptServices: true,
        initiator: { kind: 'system', trigger: 'sandbox_reconcile' },
      }),
    ).rejects.toThrow('busy');
    expect(retireLocal).not.toHaveBeenCalled();
    expect(retirePublic).not.toHaveBeenCalled();
    expect(releaseLocal).toHaveBeenCalledOnce();
    expect(releasePublic).toHaveBeenCalledOnce();
    expect(
      f.calls.some((call) => call.method === 'stopContainer' || call.method === 'removeContainer'),
    ).toBe(false);
  },
);

it.each(['local', 'public'] as const)(
  'journals recovery before %s retirement and persists its failure',
  async (failing) => {
    const check = vi.fn(async () => ({ state: 'ready' as const, detail: 'ready' }));
    const retire = async (kind: 'local' | 'public') => {
      expect((await ctx.store.sandboxUpdateState.list()).get('p')?.recovery?.state).toBe(
        'checking',
      );
      if (kind === failing) throw new Error(`${kind} connector retirement failed`);
    };
    const f = await fixture(3, 0, {
      sandboxUpdateRecovery: { capture: async () => check },
      withContainerReplace: (project, replace, beforeRetire) =>
        withPreviewProjectMutation(
          project.id,
          replace,
          {
            local: {
              beginSessionMove: async () => () => {},
              retireProjectShares: () => retire('local'),
            },
            public: {
              beginSessionMove: async () => () => {},
              retireProjectShares: () => retire('public'),
            },
          },
          beforeRetire,
        ),
    });
    f.provisioner.attachProjectBusyProbe(async () => ['preview']);
    await expect(
      f.provisioner.recreateContainer('p', {
        interruptServices: true,
        initiator: { kind: 'system', trigger: 'sandbox_reconcile' },
      }),
    ).rejects.toThrow(`${failing} connector retirement failed`);
    expect((await ctx.store.sandboxUpdateState.list()).get('p')?.recovery).toMatchObject({
      state: 'failed',
      detail: expect.stringContaining(`${failing} connector retirement failed`),
    });
    expect(check).not.toHaveBeenCalled();
    expect(
      f.calls.some((call) => call.method === 'stopContainer' || call.method === 'removeContainer'),
    ).toBe(false);
  },
);

it.each(['turn', 'window'] as const)(
  'restores the original wait when %s changes during recovery persistence',
  async (change) => {
    let reasons: ProjectActivityReason[] = ['preview'];
    const retire = vi.fn(async () => {});
    const f = await fixture(4, 59, {
      sandboxUpdateRecovery: {
        capture: async () => async () => ({ state: 'ready', detail: 'ready' }),
      },
      withContainerReplace: (project, replace, beforeRetire) =>
        withPreviewProjectMutation(
          project.id,
          replace,
          {
            local: { beginSessionMove: async () => () => {}, retireProjectShares: retire },
            public: { beginSessionMove: async () => () => {}, retireProjectShares: retire },
          },
          beforeRetire,
        ),
    });
    f.provisioner.attachProjectBusyProbe(async () => reasons);
    const initial = { since: Date.now() - 25 * 60 * 60_000, reasons: ['preview'], reportedAt: 1 };
    await ctx.store.sandboxUpdateState.set('p', initial);
    const set = ctx.store.sandboxUpdateState.set.bind(ctx.store.sandboxUpdateState);
    vi.spyOn(ctx.store.sandboxUpdateState, 'set').mockImplementation(async (id, state) => {
      await set(id, state);
      if (state.recovery?.state === 'checking') {
        if (change === 'turn') reasons = ['turn'];
        else f.setTime(5);
      }
    });
    await expect(
      f.provisioner.recreateContainer('p', {
        interruptServices: true,
        initiator: { kind: 'system', trigger: 'sandbox_reconcile' },
      }),
    ).rejects.toThrow('busy');
    expect(retire).not.toHaveBeenCalled();
    expect((await ctx.store.sandboxUpdateState.list()).get('p')).toEqual(initial);
    expect(f.provisioner.sandboxUpdateStates().get('p')).toEqual(initial);
    expect(
      f.calls.some((call) => call.method === 'stopContainer' || call.method === 'removeContainer'),
    ).toBe(false);
  },
);

it('retains the owed turn repair through retry preparation and restart without an image update', async () => {
  const f = await fixture(12);
  f.provisioner.attachProjectBusyProbe(async () => []);
  const intent = storageRefusedTurnRepair({
    projectId: 'p',
    sourceGeneration: 'generation-1',
    targetImageRef: 'target',
    failures: 1,
    now: new Date(2026, 10, 16, 11).getTime(),
    error: 'capacity',
  });
  await ctx.store.sandboxRepairIntents.record(intent);
  vi.spyOn(f.internals, 'resolveOrBuildImage').mockImplementationOnce(async () => {
    expect((await ctx.store.sandboxRepairIntents.list())[0]).toEqual(intent);
    throw new Error('Server stopped during preparation');
  });
  await expect(
    f.provisioner.repairSandboxForTurn('p', 'session', undefined, {
      requireFreshAgentGatewayIdentity: true,
    }),
  ).rejects.toThrow('Server stopped during preparation');
  expect((await ctx.store.sandboxRepairIntents.list())[0]).toEqual(intent);
  const restarted = await fixture(12);
  restarted.provisioner.attachProjectBusyProbe(async () => []);
  await restarted.provisioner.reconcileRelays([restarted.project], { updateAvailable: new Set() });
  expect(restarted.internals.runContainerPhase).toHaveBeenCalledOnce();
  expect(await ctx.store.sandboxRepairIntents.list()).toEqual([]);
});

it.each([false, true])(
  'accepts one override and restores the sandbox (forceRebuild=%s)',
  async (forceRebuild) => {
    const f = await fixture();
    let started!: () => void;
    const startedPromise = new Promise<void>((done) => {
      started = done;
    });
    let prepared!: () => void;
    const preparedPromise = new Promise<void>((done) => {
      prepared = done;
    });
    vi.mocked(f.internals.resolveOrBuildImage).mockImplementationOnce(async () => {
      started();
      await preparedPromise;
      return { imageRef: 'target', usesDevcontainerImage: true };
    });
    await ctx.store.updateProjectState('p', 'active', null, 'Previous warning');
    const running = f.provisioner.recreateContainer('p', { forceRebuild });
    await startedPromise;
    const attempt = f.provisioner.sandboxUpdateProgress().get('p')!.attemptId!;
    const first = f.provisioner.overrideSandboxUpdate('p', attempt);
    expect(await f.provisioner.overrideSandboxUpdate('p', attempt)).toBe(false);
    expect(f.provisioner.isProjectProvisioning('p')).toBe(true);
    prepared();
    await expect(running).rejects.toThrow('stopped by request');
    expect(await first).toBe(true);
    expect((await ctx.store.getProject('p'))?.provisionWarning).toBe('Previous warning');
    expect(f.provisioner.isProjectProvisioning('p')).toBe(false);
    expect(
      f.calls.some((c) => c.method === 'stopContainer' || c.method === 'removeContainer'),
    ).toBe(false);
    expect(f.internals.runContainerPhase).not.toHaveBeenCalled();
  },
);

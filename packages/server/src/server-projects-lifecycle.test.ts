import { createSealableSecretCipher, type ProjectRecord } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import { ProvisioningError } from './provisioner.js';
import {
  app,
  availableSandboxUpdates,
  bus,
  conductor,
  ctx,
  isBusy,
} from './server-fixture.test-helper.js';
import type { SandboxUpdateStatus } from './sandbox-updates.js';
import { buildServer } from './server.js';

describe('POST /projects/:id/deprovision (#174)', () => {
  function fakeDeprovisioner() {
    return {
      deprovision: vi.fn(async (projectId: string): Promise<ProjectRecord> => ({
        id: projectId,
        name: 'Fixture project',
        owner: 'heey-global',
        repo: 'verity',
        containerName: 'dev-heey-global-verity',
        imageRef: null,
        state: 'absent',
        provisionError: null,
        provisionWarning: null,
        hiddenAt: null,
        latestReleaseTag: null,
        latestReleaseName: null,
        latestReleaseUrl: null,
        latestReleasePublishedAt: null,
        createdAt: new Date('2026-06-26T00:00:00.000Z'),
        updatedAt: new Date('2026-06-26T00:00:00.000Z'),
        stateChangedAt: new Date('2026-06-26T00:00:00.000Z'),
      })),
    };
  }

  it('503s when no deprovisioner is configured', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects/p1/deprovision',
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'multi-repo provisioning is not configured' });
  });

  it('404s for an unknown project id', async () => {
    const d = fakeDeprovisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/unknown/deprovision',
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'project unknown not found' });
      expect(d.deprovision).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('refuses to deprovision while a project session is busy', async () => {
    await ctx.store.upsertProject({
      id: 'p-busy-deprovision',
      owner: 'acme',
      repo: 'busy',
      containerName: 'verity-acme--busy',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 'busy-deprovision-session',
      worktree: '/work/busy-deprovision-session',
      model: 'claude-sonnet',
      projectId: 'p-busy-deprovision',
    });
    isBusy.mockImplementation((id) => id === 'busy-deprovision-session');
    const d = fakeDeprovisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-busy-deprovision/deprovision',
      });
      expect(res.statusCode).toBe(409);
      expect(d.deprovision).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('calls deprovisioner with purge=false by default', async () => {
    await ctx.store.upsertProject({
      id: 'p1',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const d = fakeDeprovisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p1/deprovision',
      });
      expect(res.statusCode).toBe(200);
      expect(d.deprovision).toHaveBeenCalledWith('p1', { purge: false });
      expect(res.json()).toMatchObject({
        project: { id: 'p1', state: 'absent' },
      });
    } finally {
      await a.close();
    }
  });

  it('forwards purge=true from query string', async () => {
    await ctx.store.upsertProject({
      id: 'p2',
      owner: 'heey-global',
      repo: 'dev-server',
      containerName: 'dev-heey-global-dev-server',
      state: 'active',
    });
    const d = fakeDeprovisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p2/deprovision?purge=true',
      });
      expect(res.statusCode).toBe(200);
      expect(d.deprovision).toHaveBeenCalledWith('p2', { purge: true });
    } finally {
      await a.close();
    }
  });

  it('forwards purge=false from query string without purging', async () => {
    await ctx.store.upsertProject({
      id: 'p-false',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const d = fakeDeprovisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-false/deprovision?purge=false',
      });
      expect(res.statusCode).toBe(200);
      expect(d.deprovision).toHaveBeenCalledWith('p-false', { purge: false });
    } finally {
      await a.close();
    }
  });

  it('returns 500 when the deprovisioner throws', async () => {
    await ctx.store.upsertProject({
      id: 'p3',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const d = fakeDeprovisioner();
    d.deprovision.mockRejectedValue(new Error('docker boom'));
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p3/deprovision',
      });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'internal error' });
    } finally {
      await a.close();
    }
  });
});

describe('POST /projects/:id/sleep and /wake', () => {
  it('runs explicit sleep and wake through the provisioner', async () => {
    await ctx.store.upsertProject({
      id: 'p-sleep-route',
      owner: 'heey-global',
      repo: 'sleep-route',
      containerName: 'dev-heey-global-sleep-route',
      state: 'active',
    });
    const sleepProject = vi.fn(async (id: string) =>
      ctx.store.updateProjectSleepState(id, 'sleeping', {
        sleepCompatibilityFingerprint: 'sha256:test',
        sleepingSince: new Date(),
        wakeStartedAt: null,
      }),
    );
    const wakeProject = vi.fn(async (id: string) =>
      ctx.store.updateProjectSleepState(id, 'active', {
        sleepCompatibilityFingerprint: null,
        sleepingSince: null,
        wakeStartedAt: null,
      }),
    );
    const provisioner = {
      provision: vi.fn(),
      sleepProject: async (id: string) => (await sleepProject(id))!,
      wakeProject: async (id: string) => (await wakeProject(id))!,
    };
    const server = buildServer({ eventStore: ctx.store, bus, conductor, provisioner });
    try {
      const slept = await server.inject({ method: 'POST', url: '/projects/p-sleep-route/sleep' });
      expect(slept.statusCode).toBe(200);
      expect(slept.json()).toMatchObject({
        project: { state: 'active', lifecycleState: 'sleeping' },
      });
      expect(sleepProject).toHaveBeenCalledOnce();

      const woke = await server.inject({ method: 'POST', url: '/projects/p-sleep-route/wake' });
      expect(woke.statusCode).toBe(200);
      expect(woke.json()).toMatchObject({ project: { state: 'active' } });
      expect(wakeProject).toHaveBeenCalledOnce();
    } finally {
      await server.close();
    }
  });

  it('rejects an active wake when a sandbox mutation prevents takeover', async () => {
    await ctx.store.upsertProject({
      id: 'p-wake-mutation',
      owner: 'test',
      repo: 'wake-mutation',
      containerName: 'wake-mutation',
      state: 'active',
    });
    const provisioner = {
      provision: vi.fn(),
      wakeProject: vi.fn(),
      tryBeginProjectSandboxActivity: vi.fn(() => false),
      endProjectSandboxActivity: vi.fn(),
    };
    const server = buildServer({ eventStore: ctx.store, bus, conductor, provisioner });
    try {
      const response = await server.inject({
        method: 'POST',
        url: '/projects/p-wake-mutation/wake',
      });
      expect(response.statusCode).toBe(409);
      expect(provisioner.endProjectSandboxActivity).not.toHaveBeenCalled();
      expect(provisioner.wakeProject).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  it('keeps a stuck waking project a conflict when no wake is in flight', async () => {
    await ctx.store.upsertProject({
      id: 'p-stuck-waking',
      owner: 'heey-global',
      repo: 'stuck-waking',
      containerName: 'dev-heey-global-stuck-waking',
      state: 'waking',
    });
    const provisioner = {
      provision: vi.fn(),
      sleepProject: vi.fn(),
      wakeProject: vi.fn(),
      // The real provisioner refuses a `waking` row it has no attempt for, e.g. after a restart.
      ensureProjectSandboxAwake: vi.fn(async (id: string) => {
        throw new ProvisioningError(`project ${id} is waking`);
      }),
    };
    const server = buildServer({ eventStore: ctx.store, bus, conductor, provisioner });
    try {
      const response = await server.inject({
        method: 'POST',
        url: '/projects/p-stuck-waking/wake',
      });
      expect(response.statusCode).toBe(409);
      expect(provisioner.ensureProjectSandboxAwake).toHaveBeenCalledOnce();
    } finally {
      await server.close();
    }
  });

  it('rejects a transition from the wrong lifecycle state', async () => {
    await ctx.store.upsertProject({
      id: 'p-failed-sleep-route',
      owner: 'heey-global',
      repo: 'failed-sleep-route',
      containerName: 'dev-heey-global-failed-sleep-route',
      state: 'failed',
    });
    const provisioner = {
      provision: vi.fn(),
      sleepProject: vi.fn(),
      wakeProject: vi.fn(),
    };
    const server = buildServer({ eventStore: ctx.store, bus, conductor, provisioner });
    try {
      const response = await server.inject({
        method: 'POST',
        url: '/projects/p-failed-sleep-route/sleep',
      });
      expect(response.statusCode).toBe(409);
      expect(provisioner.sleepProject).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });
});

describe('POST /projects/:id/repair', () => {
  function fakeProvisioner() {
    return {
      provision: vi.fn(async (projectId: string): Promise<ProjectRecord> => ({
        id: projectId,
        name: 'Fixture project',
        owner: 'heey-global',
        repo: 'verity',
        containerName: 'dev-heey-global-verity',
        imageRef: null,
        state: 'active',
        provisionError: null,
        provisionWarning: null,
        hiddenAt: null,
        latestReleaseTag: null,
        latestReleaseName: null,
        latestReleaseUrl: null,
        latestReleasePublishedAt: null,
        createdAt: new Date('2026-06-26T00:00:00.000Z'),
        updatedAt: new Date('2026-06-26T00:00:00.000Z'),
        stateChangedAt: new Date('2026-06-26T00:00:00.000Z'),
      })),
    };
  }

  it('503s when no provisioner is configured', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects/p1/repair',
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'multi-repo provisioning is not configured' });
  });

  it('404s for an unknown project id', async () => {
    const provisioner = fakeProvisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, provisioner });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/unknown/repair',
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'project unknown not found' });
      expect(provisioner.provision).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('503s without queuing repair when the secret store is sealed', async () => {
    await ctx.store.upsertProject({
      id: 'p-repair-sealed',
      owner: 'heey-global',
      repo: 'k8s',
      containerName: 'verity-heey-global--k8s',
      state: 'failed',
    });
    const provisioner = fakeProvisioner();
    const sealed = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      secretCipher: createSealableSecretCipher(),
    });
    try {
      const res = await sealed.inject({
        method: 'POST',
        url: '/projects/p-repair-sealed/repair',
      });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ error: 'secret store is sealed', status: 'sealed' });
      expect(provisioner.provision).not.toHaveBeenCalled();
      expect(await ctx.store.getProject('p-repair-sealed')).toMatchObject({ state: 'failed' });
    } finally {
      await sealed.close();
    }
  });

  it('queues repair provisioning and returns the cloning project immediately', async () => {
    await ctx.store.upsertProject({
      id: 'p-repair',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'failed',
    });
    const provisioner = fakeProvisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, provisioner });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-repair/repair',
      });
      expect(res.statusCode).toBe(202);
      expect(provisioner.provision).toHaveBeenCalledWith('p-repair', {
        confirmWarnings: false,
        initiator: { kind: 'user', userId: null },
      });
      expect(res.json()).toMatchObject({
        project: { id: 'p-repair', state: 'cloning', provisionError: null },
      });
    } finally {
      await a.close();
    }
  });

  it('404s for a soft-deleted project instead of resurrecting it', async () => {
    await ctx.store.upsertProject({
      id: 'p-repair-hidden',
      owner: 'heey-global',
      repo: 'website',
      containerName: 'verity-heey-global--website',
      state: 'failed',
    });
    await ctx.store.hideProject('p-repair-hidden');
    const provisioner = fakeProvisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, provisioner });
    try {
      const res = await a.inject({ method: 'POST', url: '/projects/p-repair-hidden/repair' });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'project p-repair-hidden not found' });
      expect(provisioner.provision).not.toHaveBeenCalled();
      // Still hidden, still failed — repair never touched it.
      const still = await ctx.store.getProject('p-repair-hidden');
      expect(still?.hiddenAt).not.toBeNull();
      expect(still?.state).toBe('failed');
    } finally {
      await a.close();
    }
  });
});

describe('sandbox lifecycle while Verity changes the sandbox itself', () => {
  it('explains a refused pause instead of failing with an internal error', async () => {
    await ctx.store.upsertProject({
      id: 'p-pause-during-update',
      name: 'Pause during update',
      owner: 'heey-global',
      repo: 'pause-during-update',
      containerName: 'dev-heey-global-pause-during-update',
      state: 'active',
    });
    const provisioner = {
      provision: vi.fn(),
      wakeProject: vi.fn(),
      sleepProject: vi.fn(async (id: string): Promise<ProjectRecord> => {
        throw new ProvisioningError(`project ${id} already has a mutation in progress`);
      }),
    };
    const server = buildServer({ eventStore: ctx.store, bus, conductor, provisioner });
    try {
      const response = await server.inject({
        method: 'POST',
        url: '/projects/p-pause-during-update/sleep',
      });
      expect(response.statusCode).toBe(409);
      const { error } = response.json<{ error: string }>();
      expect(error).toContain('“Pause during update”');
      // The barrier's own wording and the project's ID are internals.
      expect(error).not.toMatch(/mutation|p-pause-during-update/);
    } finally {
      await server.close();
    }
  });

  it("reports the replacement's phase and queue position with the update", async () => {
    for (const id of ['p-queued', 'p-idle'])
      await ctx.store.upsertProject({
        id,
        owner: 'heey-global',
        repo: id,
        containerName: `dev-heey-global--${id}`,
        state: 'active',
      });
    const since = Date.parse('2026-12-21T20:55:00.000Z');
    const server = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      sandboxUpdates: availableSandboxUpdates(),
      provisioner: {
        provision: vi.fn(),
        sandboxUpdateProgress: () =>
          new Map([['p-queued', { phase: 'queued' as const, ahead: 2, since }]]),
      },
    });
    try {
      const overview = (await server.inject({ method: 'GET', url: '/projects' })).json<
        Array<{ id: string; sandboxUpdate: SandboxUpdateStatus }>
      >();
      const byId = new Map(overview.map((project) => [project.id, project.sandboxUpdate]));
      expect(byId.get('p-queued')?.progress).toEqual({
        phase: 'queued',
        ahead: 2,
        since: '2026-12-21T20:55:00.000Z',
      });
      expect(byId.get('p-queued')?.selfRepair).toBe('converging');
      expect(byId.get('p-idle')?.progress).toBeUndefined();
    } finally {
      await server.close();
    }
  });
});

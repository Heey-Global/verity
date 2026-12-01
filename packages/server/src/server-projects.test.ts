import { type ProjectRecord } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import type { ReleaseSummary } from './github.js';
import { DEVCONTAINER_IMAGE_PREFIX } from './provisioner.js';
import type { SandboxUpdateStatus } from './sandbox-updates.js';
import {
  app,
  AVAILABLE_SANDBOX_UPDATE,
  availableSandboxUpdates,
  bus,
  conductor,
  ctx,
} from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

/** Without the auth gate every request acts as the seeded administrator. */
const IMPLICIT_ADMIN = '00000000-0000-4000-8000-000000000001';

describe('GET /projects (#174)', () => {
  it('lists all available repository-cache rows for pickers', async () => {
    await ctx.store.upsertProject({
      id: 'p-picker',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global--verity',
      state: 'absent',
    });

    const res = await app.inject({ method: 'GET', url: '/github/repositories' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject([
      {
        id: 'p-picker',
        owner: 'heey-global',
        repo: 'verity',
        state: 'absent',
      },
    ]);
  });
  it('keeps repositories that already back a project in the picker list', async () => {
    // `p-absent` was never added; `p-active` is an existing project. A repository
    // may back several projects, so both stay selectable — the used one as the
    // repository alone, without the other project's identity or state.
    await ctx.store.upsertProject({
      id: 'p-absent',
      owner: 'heey-global',
      repo: 'available',
      containerName: 'dev-heey-global--available',
      state: 'absent',
    });
    await ctx.store.upsertProject({
      id: 'p-active',
      owner: 'heey-global',
      repo: 'added',
      containerName: 'dev-heey-global--added',
      state: 'active',
    });
    const res = await app.inject({ method: 'GET', url: '/github/repositories' });
    expect(res.statusCode).toBe(200);
    const listed = res.json<{ id: string; repo: string; state: string }[]>();
    expect(listed.map(({ repo }) => repo).sort()).toEqual(['added', 'available']);
    expect(listed.find(({ repo }) => repo === 'available')).toMatchObject({
      id: 'p-absent',
      state: 'absent',
    });
    expect(listed.find(({ repo }) => repo === 'added')).toMatchObject({
      id: 'repository:heey-global/added',
      state: 'absent',
    });
  });

  it('never exposes a removed active project through the picker', async () => {
    await ctx.store.upsertProject({
      id: 'p-removed',
      owner: 'heey-global',
      repo: 'removed',
      containerName: 'verity-heey-global--removed',
      state: 'active',
      overviewVisible: true,
    });
    await ctx.store.hideProject('p-removed');

    const res = await app.inject({ method: 'GET', url: '/github/repositories' });

    const [entry] = res.json<Record<string, unknown>[]>();
    expect(entry).toMatchObject({
      id: 'repository:heey-global/removed',
      repo: 'removed',
      state: 'absent',
    });
    // Nothing of the removed project itself may travel with the repository.
    expect(JSON.stringify(entry)).not.toContain('p-removed');
    expect(JSON.stringify(entry)).not.toContain('verity-heey-global--removed');
  });

  it('resolves a session by repository past an installation placeholder', async () => {
    // A placeholder with configuration stays instance 1 when a local project
    // links as instance 2; it is not a second project to choose between.
    await ctx.store.upsertProject({
      id: 'p-placeholder',
      owner: 'northwind',
      repo: 'shop',
      containerName: 'verity-northwind--shop',
      state: 'absent',
    });
    await ctx.store.updateProjectSettings('p-placeholder', { defaultBranch: 'develop' });
    await ctx.store.createProject({
      id: 'p-local',
      owner: 'local',
      repo: 'storefront',
      containerName: 'verity-local--storefront',
      kind: 'local',
      cloneDir: 'local-storefront',
      state: 'absent',
      overviewVisible: true,
    });
    const target = { owner: 'northwind', repo: 'shop' };
    expect(await ctx.store.reserveProjectIdentity('p-local', target)).toBe(true);
    expect(await ctx.store.linkProjectToGitHub('p-local', target)).toMatchObject({
      repositoryInstance: 2,
    });
    const spawning = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: { provision: vi.fn() },
      projectCloneRoot: '/clones',
      projectBackend: {} as never,
    });
    try {
      const res = await spawning.inject({
        method: 'POST',
        url: '/sessions',
        payload: { project: 'northwind/shop' },
      });
      expect(res.json<{ error?: string }>().error ?? '').not.toMatch(/several projects/);
    } finally {
      await spawning.close();
    }
  });

  it('lists a repository once however many projects use it', async () => {
    for (const id of ['p-first', 'p-second']) {
      await ctx.store.createRepositoryProject({
        id,
        owner: 'northwind',
        repo: 'shop',
        containerName: 'verity-northwind--shop',
        state: 'absent',
        overviewVisible: true,
      });
    }

    const res = await app.inject({ method: 'GET', url: '/github/repositories' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject([{ owner: 'northwind', repo: 'shop' }]);
    expect(res.json()).toHaveLength(1);
  });

  it('creates a second project when POST /projects names a used repository', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { repo: 'northwind/shop' },
    });
    const second = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { repo: 'northwind/shop' },
    });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    const a = first.json<{ project: { id: string; cloneDir: string | null } }>().project;
    const b = second.json<{ project: { id: string; cloneDir: string | null } }>().project;
    expect(b.id).not.toBe(a.id);
    expect(b.cloneDir).toBe(`northwind-shop-${b.id}`);
    const overview = await app.inject({ method: 'GET', url: '/projects' });
    expect(
      overview
        .json<{ id: string }[]>()
        .map(({ id }) => id)
        .sort(),
    ).toEqual([a.id, b.id].sort());
  });

  it('refuses to guess a project when a session names a shared repository', async () => {
    for (const id of ['p-first', 'p-second']) {
      await ctx.store.createRepositoryProject({
        id,
        owner: 'northwind',
        repo: 'shop',
        containerName: 'verity-northwind--shop',
        state: 'active',
        overviewVisible: true,
      });
    }
    const spawning = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: { provision: vi.fn() },
      projectCloneRoot: '/clones',
      projectBackend: {} as never,
    });
    try {
      const res = await spawning.inject({
        method: 'POST',
        url: '/sessions',
        payload: { project: 'northwind/shop' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json<{ error: string }>().error).toMatch(/several projects use northwind\/shop/);
    } finally {
      await spawning.close();
    }
  });
  it('hides absent repository-cache rows from the overview project list', async () => {
    await ctx.store.upsertProject({
      id: 'p-local',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global--verity',
      state: 'absent',
    });

    const res = await app.inject({ method: 'GET', url: '/projects' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it('checks sandbox updates once for the whole overview, not once per project', async () => {
    // The overview polls several times a minute per client, and the update
    // check reaches ghcr.io. A per-project call multiplied one registry answer
    // by the project count on every one of those polls.
    for (const id of ['p-one', 'p-two', 'p-three']) {
      await ctx.store.upsertProject({
        id,
        owner: 'heey-global',
        repo: id,
        containerName: `dev-heey-global--${id}`,
        state: 'active',
      });
    }
    const checker = availableSandboxUpdates();
    const overview = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      sandboxUpdates: checker,
    });

    const res = await overview.inject({ method: 'GET', url: '/projects' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveLength(3);
    expect(checker.status).not.toHaveBeenCalled();
    expect(checker.statusAll).toHaveBeenCalledTimes(1);
    expect(checker.statusAll.mock.calls[0]?.[0].map((project) => project.id)).toEqual([
      'p-one',
      'p-two',
      'p-three',
    ]);
    await overview.close();
  });

  it('reports converging self-repair by default and stalled only when the provisioner says so', async () => {
    // The overview icon hangs off this bit. The checker never sets it — it
    // compares images and knows nothing about the reconciler — so a deployment
    // whose provisioner does not classify sandboxes must still read as
    // "converging", not as a fault.
    await ctx.store.upsertProject({
      id: 'p-stalled',
      owner: 'heey-global',
      repo: 'stalled',
      containerName: 'dev-heey-global--stalled',
      state: 'active',
    });
    await ctx.store.upsertProject({
      id: 'p-fine',
      owner: 'heey-global',
      repo: 'fine',
      containerName: 'dev-heey-global--fine',
      state: 'active',
    });
    const withoutProvisioner = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      sandboxUpdates: availableSandboxUpdates(),
    });
    const plain: Array<{ sandboxUpdate: { selfRepair: string } }> = (
      await withoutProvisioner.inject({ method: 'GET', url: '/projects' })
    ).json();
    expect(plain.map((project) => project.sandboxUpdate.selfRepair)).toEqual([
      'converging',
      'converging',
    ]);
    await withoutProvisioner.close();

    const overview = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      sandboxUpdates: availableSandboxUpdates(),
      provisioner: {
        provision: vi.fn(),
        unrepairedSandboxes: () => new Set(['p-stalled']),
      },
    });
    const body: Array<{ id: string; sandboxUpdate: { selfRepair: string } }> = (
      await overview.inject({ method: 'GET', url: '/projects' })
    ).json();
    expect(
      Object.fromEntries(
        body.map((project) => [project.id, project.sandboxUpdate.selfRepair] as const),
      ),
    ).toEqual({ 'p-stalled': 'stalled', 'p-fine': 'converging' });
    await overview.close();
  });

  it('reports the last failed recreate with its time, whether the retry is running or stalled', async () => {
    // Without a time, an earlier refusal reads as the current attempt's while the
    // retry waits for the build slot.
    for (const [id, repo] of [
      ['p-retrying', 'retrying'],
      ['p-stuck', 'stuck'],
      ['p-clean', 'clean'],
    ] as const)
      await ctx.store.upsertProject({
        id,
        owner: 'heey-global',
        repo,
        containerName: `dev-heey-global--${repo}`,
        state: 'active',
      });
    const at = Date.UTC(2026, 10, 10, 14, 41, 24);
    const server = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      sandboxUpdates: availableSandboxUpdates(),
      provisioner: {
        provision: vi.fn(),
        unrepairedSandboxes: () => new Set(['p-stuck']),
        sandboxRepairLastFailures: () =>
          new Map([
            ['p-retrying', { at, message: 'Build storage admission rejected' }],
            ['p-stuck', { at, message: 'Build storage admission rejected' }],
          ]),
      },
    });
    const body: Array<{
      id: string;
      sandboxUpdate: { selfRepair: string; lastRepairFailure: unknown };
    }> = (await server.inject({ method: 'GET', url: '/projects' })).json();
    const byId = Object.fromEntries(body.map((project) => [project.id, project.sandboxUpdate]));
    const failure = { at: '2026-11-10T14:41:24.000Z', message: 'Build storage admission rejected' };
    expect(byId['p-retrying']).toMatchObject({
      selfRepair: 'converging',
      lastRepairFailure: failure,
    });
    expect(byId['p-stuck']).toMatchObject({ selfRepair: 'stalled', lastRepairFailure: failure });
    expect(byId['p-clean']).toMatchObject({ selfRepair: 'converging', lastRepairFailure: null });
    await server.close();
  });

  it('reports a stalled failed rebuild even when the image status is unknown', async () => {
    const project = await ctx.store.upsertProject({
      id: 'p-failed-rebuild',
      owner: 'heey-global',
      repo: 'failed-rebuild',
      containerName: 'dev-heey-global--failed-rebuild',
      state: 'failed',
    });
    const unknown: SandboxUpdateStatus = {
      ...AVAILABLE_SANDBOX_UPDATE,
      state: 'unknown',
      kind: null,
      category: null,
      reason: 'project is not active',
      current: null,
      target: null,
    };
    const server = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      sandboxUpdates: {
        status: vi.fn(async () => unknown),
        statusAll: vi.fn(async () => new Map([[project.id, unknown]])),
      },
      provisioner: {
        provision: vi.fn(),
        unrepairedSandboxes: () => new Set([project.id]),
      },
    });

    const body: Array<{ id: string; sandboxUpdate: SandboxUpdateStatus }> = (
      await server.inject({ method: 'GET', url: '/projects' })
    ).json();
    expect(body[0]?.sandboxUpdate).toMatchObject({ state: 'unknown', selfRepair: 'stalled' });
    await server.close();
  });

  it('stamps the same self-repair verdict on the single-project routes', async () => {
    // The overview is not the only surface that reads the bit: the detail screen
    // renders the summary from it, and the setup-status PATCH is what the app
    // holds onto after finishing onboarding. All three have to agree, or the
    // project screen contradicts the icon that sent the operator to it.
    for (const id of ['p-stalled', 'p-fine']) {
      await ctx.store.upsertProject({
        id,
        owner: 'heey-global',
        repo: id,
        containerName: `dev-heey-global--${id}`,
        state: 'active',
      });
    }
    const server = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      sandboxUpdates: availableSandboxUpdates(),
      provisioner: {
        provision: vi.fn(),
        unrepairedSandboxes: () => new Set(['p-stalled']),
      },
    });

    for (const [id, expected] of [
      ['p-stalled', 'stalled'],
      ['p-fine', 'converging'],
    ]) {
      const detail: { project: { sandboxUpdate: { selfRepair: string } } } = (
        await server.inject({ method: 'GET', url: `/projects/${id}` })
      ).json();
      expect(detail.project.sandboxUpdate.selfRepair).toBe(expected);

      const patched: { sandboxUpdate: { selfRepair: string } } = (
        await server.inject({
          method: 'PATCH',
          url: `/projects/${id}/setup-status`,
          payload: { status: 'complete' },
        })
      ).json();
      expect(patched.sandboxUpdate.selfRepair).toBe(expected);
    }
    await server.close();
  });

  it('reports a turn-blocked update on every surface, as stalled AND as blocked', async () => {
    // Two silent failures meet here. The first: the reconciler defers the
    // recreate around a live turn forever by design, and without this overlay the
    // app is told `converging` — "Verity is rebuilding this sandbox" — about a
    // rebuild that starts only once the operator cancels the turn.
    //
    // The second is why `selfRepair` is set as well. Installed apps parse that
    // field with a closed enum, so the blocked state cannot BE a new member; the
    // glyph those apps already draw is the `stalled` one, and dropping it here
    // would leave every app older than this change silent about a wait only the
    // operator can end. Newer apps read `turnBlocked` and say something truer.
    for (const id of ['p-blocked', 'p-fine']) {
      await ctx.store.upsertProject({
        id,
        owner: 'heey-global',
        repo: id,
        containerName: `dev-heey-global--${id}`,
        state: 'active',
      });
    }
    const server = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      sandboxUpdates: availableSandboxUpdates(),
      provisioner: {
        provision: vi.fn(),
        unrepairedSandboxes: () => new Set<string>(),
        turnBlockedSandboxes: () => new Set(['p-blocked']),
        sandboxUpdateBlockers: () => new Map([['p-blocked', ['preview'] as const]]),
      },
    });

    const overview: Array<{ id: string; sandboxUpdate: SandboxUpdateStatus }> = (
      await server.inject({ method: 'GET', url: '/projects' })
    ).json();
    expect(
      Object.fromEntries(
        overview.map(
          (project) =>
            [
              project.id,
              [
                project.sandboxUpdate.selfRepair,
                project.sandboxUpdate.turnBlocked,
                project.sandboxUpdate.blockedBy,
              ],
            ] as const,
        ),
      ),
      // `blockedBy` names the preview holding the update, so the app can ask for
      // the preview to stop rather than for a turn that is not running.
    ).toEqual({
      'p-blocked': ['stalled', true, ['preview']],
      'p-fine': ['converging', false, []],
    });

    for (const [id, blocked] of [
      ['p-blocked', true],
      ['p-fine', false],
    ] as const) {
      const detail: { project: { sandboxUpdate: SandboxUpdateStatus } } = (
        await server.inject({ method: 'GET', url: `/projects/${id}` })
      ).json();
      expect(detail.project.sandboxUpdate.turnBlocked).toBe(blocked);

      const patched: { sandboxUpdate: SandboxUpdateStatus } = (
        await server.inject({
          method: 'PATCH',
          url: `/projects/${id}/setup-status`,
          payload: { status: 'complete' },
        })
      ).json();
      expect(patched.sandboxUpdate.turnBlocked).toBe(blocked);
    }
    await server.close();
  });

  it('does not report a blocked turn about a sandbox that has nothing to update', async () => {
    // The reconciler's deferral counter is pruned a tick after the turn ends or
    // the update lands, so it can still name a project whose update has already
    // gone through. Overlaying the report onto a `current` sandbox would tell the
    // operator to cancel a turn to apply an update that is no longer missing.
    const project = await ctx.store.upsertProject({
      id: 'p-current',
      owner: 'heey-global',
      repo: 'current',
      containerName: 'dev-heey-global--current',
      state: 'active',
    });
    const current: SandboxUpdateStatus = { ...AVAILABLE_SANDBOX_UPDATE, state: 'current' };
    const server = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      sandboxUpdates: {
        status: vi.fn(async () => current),
        statusAll: vi.fn(async () => new Map([[project.id, current]])),
      },
      provisioner: {
        provision: vi.fn(),
        unrepairedSandboxes: () => new Set<string>(),
        turnBlockedSandboxes: () => new Set([project.id]),
      },
    });

    const body: Array<{ sandboxUpdate: SandboxUpdateStatus }> = (
      await server.inject({ method: 'GET', url: '/projects' })
    ).json();
    expect(body[0]?.sandboxUpdate).toMatchObject({
      state: 'current',
      selfRepair: 'converging',
      turnBlocked: false,
    });
    await server.close();
  });

  it('keeps Verity Control out of the batch and still answers for it', async () => {
    // Control-plane rows never had a sandbox update check; batching must not
    // hand them one, nor lose the answer for the projects that do get checked.
    await ctx.store.updateVeritySettings({ advancedModeEnabled: true });
    await ctx.store.upsertProject({
      id: 'p-active',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global--verity',
      state: 'active',
      overviewVisible: true,
    });
    const checker = availableSandboxUpdates();
    const overview = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      sandboxUpdates: checker,
    });

    const body: Array<Record<string, unknown>> = (
      await overview.inject({ method: 'GET', url: '/projects' })
    ).json();

    expect(checker.statusAll.mock.calls[0]?.[0].map((project) => project.id)).toEqual(['p-active']);
    expect(body.map((project) => project.id)).toEqual(['verity-control', 'p-active']);
    expect(body[0]?.sandboxUpdate).toMatchObject({ state: 'unknown' });
    expect(body[1]?.sandboxUpdate).toMatchObject({ state: 'available', target: 'new' });
    await overview.close();
  });

  it('hides Verity Control from the overview until advanced mode is enabled', async () => {
    const res = await app.inject({ method: 'GET', url: '/projects' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
    expect(await ctx.store.getProject('verity-control')).toBeUndefined();
  });

  it('adds Verity Control as the first overview project when advanced mode is enabled', async () => {
    await ctx.store.updateVeritySettings({ advancedModeEnabled: true });
    await ctx.store.upsertProject({
      id: 'p-active',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global--verity',
      state: 'active',
      overviewVisible: true,
    });

    const res = await app.inject({ method: 'GET', url: '/projects' });
    expect(res.statusCode).toBe(200);
    const body: Array<Record<string, unknown>> = res.json();
    expect(body.map((project) => project.id)).toEqual(['verity-control', 'p-active']);
    expect(body[0]).toMatchObject({
      id: 'verity-control',
      kind: 'control_plane',
      owner: 'verity',
      repo: 'control',
      state: 'active',
      setupStatus: 'complete',
    });
    expect(body[0]).not.toHaveProperty('hiddenAt');
    expect(body[1]).not.toHaveProperty('kind');
  });

  it('self-heals Verity Control back to active when the overview is loaded', async () => {
    await ctx.store.updateVeritySettings({ advancedModeEnabled: true });
    await ctx.store.upsertProject({
      id: 'verity-control',
      kind: 'control_plane',
      owner: 'verity',
      repo: 'control',
      containerName: 'verity-control',
      state: 'failed',
      overviewVisible: true,
    });

    const res = await app.inject({ method: 'GET', url: '/projects' });

    expect(res.statusCode).toBe(200);
    expect(res.json()[0]).toMatchObject({
      id: 'verity-control',
      kind: 'control_plane',
      state: 'active',
      setupStatus: 'complete',
    });
    await expect(ctx.store.getProject('verity-control')).resolves.toMatchObject({
      state: 'active',
      provisionError: null,
      setupStatus: 'complete',
    });
  });

  it('keeps explicitly added paused projects in the overview and in the picker', async () => {
    await ctx.store.upsertProject({
      id: 'p-paused',
      owner: 'heey-global',
      repo: 'paused',
      containerName: 'dev-heey-global--paused',
      state: 'absent',
      overviewVisible: true,
    });

    const overview = await app.inject({ method: 'GET', url: '/projects' });
    expect(overview.statusCode).toBe(200);
    expect(overview.json()).toMatchObject([{ id: 'p-paused', repo: 'paused', state: 'absent' }]);

    // The repository stays selectable for another project, without exposing
    // this project's identity.
    const picker = await app.inject({ method: 'GET', url: '/github/repositories' });
    expect(picker.statusCode).toBe(200);
    expect(picker.json()).toMatchObject([{ id: 'repository:heey-global/paused', repo: 'paused' }]);
  });

  it('offers soft-deleted absent projects in the picker so re-add can restore them', async () => {
    await ctx.store.upsertProject({
      id: 'p-deleted',
      owner: 'heey-global',
      repo: 'deleted',
      containerName: 'dev-heey-global--deleted',
      state: 'absent',
      overviewVisible: true,
    });
    await ctx.store.hideProject('p-deleted');

    const overview = await app.inject({ method: 'GET', url: '/projects' });
    expect(overview.statusCode).toBe(200);
    expect(overview.json()).toEqual([]);

    const picker = await app.inject({ method: 'GET', url: '/github/repositories' });
    expect(picker.statusCode).toBe(200);
    expect(picker.json()).toMatchObject([
      { id: 'repository:heey-global/deleted', repo: 'deleted', state: 'absent' },
    ]);
    // Choosing it again restores the removed project rather than forking one.
    const readd = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { repo: 'heey-global/deleted' },
    });
    expect(readd.statusCode).toBe(201);
    expect(readd.json()).toMatchObject({ project: { id: 'p-deleted', hiddenAt: null } });
  });

  it('returns the provider list when configured (ProjectRecord shape round-trip)', async () => {
    const projects: ProjectRecord[] = [
      {
        id: 'p1',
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
      },
      {
        id: 'p2',
        name: 'Fixture project',
        owner: 'heey-global',
        repo: 'dev-server',
        containerName: 'dev-heey-global-dev-server',
        imageRef: null,
        state: 'failed',
        provisionError: 'git clone 404',
        provisionWarning: null,
        hiddenAt: null,
        latestReleaseTag: null,
        latestReleaseName: null,
        latestReleaseUrl: null,
        latestReleasePublishedAt: null,
        createdAt: new Date('2026-06-26T00:00:00.000Z'),
        updatedAt: new Date('2026-06-26T00:00:00.000Z'),
        stateChangedAt: new Date('2026-06-26T00:00:00.000Z'),
      },
    ];
    const withProjects = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      listProjects: () => Promise.resolve(projects),
    });
    try {
      const res = await withProjects.inject({ method: 'GET', url: '/projects' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toHaveLength(1);
      expect(body[0]).toMatchObject({
        id: 'p2',
        owner: 'heey-global',
        repo: 'dev-server',
        state: 'failed',
        provisionError: 'git clone 404',
        provisionWarning: null,
      });
      // `hiddenAt` is an internal soft-delete marker — never on the public wire.
      expect(body[0]).not.toHaveProperty('hiddenAt');
    } finally {
      await withProjects.close();
    }
  });

  it('projects sleep states through an additive field for older clients', async () => {
    const project = await ctx.store.upsertProject({
      id: 'p-sleeping-wire',
      owner: 'heey-global',
      repo: 'sleeping-wire',
      containerName: 'dev-heey-global-sleeping-wire',
      state: 'sleeping',
    });
    const withProjects = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      listProjects: () => Promise.resolve([project]),
    });
    try {
      const res = await withProjects.inject({ method: 'GET', url: '/projects' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject([
        { id: project.id, state: 'active', lifecycleState: 'sleeping' },
      ]);
      expect(res.json()[0]).not.toHaveProperty('sleepCompatibilityFingerprint');
    } finally {
      await withProjects.close();
    }
  });

  // The startup drift report only reaches a server log. These carry the same
  // verdict per project onto the wire so the app can show it.
  describe('toolkit drift on the project wire shape', () => {
    const CURRENT = 'sha256:current';
    const projectRow = (overrides: Partial<ProjectRecord> = {}): ProjectRecord => ({
      id: 'p-drift',
      name: 'Fixture project',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      imageRef: `ghcr.io/heey-global/${DEVCONTAINER_IMAGE_PREFIX}verity:latest`,
      state: 'active',
      provisionError: null,
      provisionWarning: null,
      toolkitIdentity: CURRENT,
      hiddenAt: null,
      latestReleaseTag: null,
      latestReleaseName: null,
      latestReleaseUrl: null,
      latestReleasePublishedAt: null,
      createdAt: new Date('2026-06-26T00:00:00.000Z'),
      updatedAt: new Date('2026-06-26T00:00:00.000Z'),
      stateChangedAt: new Date('2026-06-26T00:00:00.000Z'),
      ...overrides,
    });

    const driftOf = async (
      project: ProjectRecord,
      toolkitIdentity: () => Promise<string | undefined> = () => Promise.resolve(CURRENT),
    ): Promise<unknown> => {
      const server = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        listProjects: () => Promise.resolve([project]),
        toolkitIdentity,
      });
      try {
        const body = (await server.inject({ method: 'GET', url: '/projects' })).json<
          { toolkitDrift: unknown }[]
        >();
        return body[0]?.toolkitDrift;
      } finally {
        await server.close();
      }
    };

    it('reports a matching image as matching, and a stale one as drifted', async () => {
      expect(await driftOf(projectRow())).toEqual({
        verdict: 'matches',
        carrier: 'devcontainer',
      });
      expect(await driftOf(projectRow({ toolkitIdentity: 'sha256:other' }))).toEqual({
        verdict: 'drifted',
        carrier: 'devcontainer',
      });
    });

    // No verdict, and never "matches": base-image projects are never attested,
    // so `unknown` is their permanent state, and a banner on it would be always
    // on for most of the fleet with nothing that clears it.
    it('carries no verdict for an unrecorded toolkit identity', async () => {
      expect(await driftOf(projectRow({ toolkitIdentity: null }))).toBeNull();
    });

    // A Server that ships no bundle cannot compare. That is a deployment fault
    // reported by the startup log — not a per-project banner, and not an all-clear.
    it('carries no verdict when this Server ships no toolkit bundle', async () => {
      expect(await driftOf(projectRow(), () => Promise.resolve(undefined))).toBeNull();
    });

    // A broken bundle read is a deployment fault, not a reason to 500 the whole
    // project list. It must not become `matches` either: on the wire it carries
    // no verdict, and the fault is announced by the server log below.
    it('degrades to no verdict when the bundle cannot be read, and still serves the list', async () => {
      expect(await driftOf(projectRow(), () => Promise.reject(new Error('EACCES')))).toBeNull();
    });

    // `isDriftReportable` declines these rows. null carries no verdict — never
    // `matches` — so nothing downstream can read it as a verified toolkit.
    it('is null for a row the drift report declines to judge', async () => {
      expect(await driftOf(projectRow({ state: 'failed' }))).toBeNull();
    });

    // Degrading quietly would hide the packaging or mount fault behind a fleet
    // of missing verdicts with nothing anywhere saying why. But the cache
    // drops a rejected read, so every project on every poll retries it — logging
    // per project would bury the line in its own repetition.
    it('logs an unreadable bundle once while it stays unreadable', async () => {
      const server = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        listProjects: () => Promise.resolve([projectRow(), projectRow({ id: 'p-drift-2' })]),
        toolkitIdentity: () => Promise.reject(new Error('EACCES')),
      });
      const logged = vi.spyOn(server.log, 'error');
      try {
        await server.inject({ method: 'GET', url: '/projects' });
        await server.inject({ method: 'GET', url: '/projects' });
        const toolkitLines = logged.mock.calls.filter(([, message]) =>
          String(message).includes('bundled sandbox toolkit'),
        );
        expect(toolkitLines).toHaveLength(1);
      } finally {
        logged.mockRestore();
        await server.close();
      }
    });

    // Detail is the screen that shows the full notice and offers Repair, so the
    // verdict has to reach it too — the list route carrying it is not enough.
    it('carries the verdict on the project detail route as well', async () => {
      await ctx.store.upsertProject({
        id: 'p-drift-detail',
        owner: 'heey-global',
        repo: 'verity',
        containerName: 'dev-heey-global-verity',
        state: 'active',
      });
      await ctx.store.recordProjectImageRef(
        'p-drift-detail',
        `ghcr.io/heey-global/${DEVCONTAINER_IMAGE_PREFIX}verity:latest`,
        'sha256:recorded-elsewhere',
      );
      const server = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        toolkitIdentity: () => Promise.resolve(CURRENT),
      });
      try {
        const res = await server.inject({ method: 'GET', url: '/projects/p-drift-detail' });
        expect(res.statusCode).toBe(200);
        expect(res.json<{ project: { toolkitDrift: unknown } }>().project.toolkitDrift).toEqual({
          verdict: 'drifted',
          carrier: 'devcontainer',
        });
      } finally {
        await server.close();
      }
    });
  });

  it('returns an empty list (200, not 503) when the provider yields none', async () => {
    const withProjects = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      listProjects: () => Promise.resolve([]),
    });
    try {
      const res = await withProjects.inject({ method: 'GET', url: '/projects' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([]);
    } finally {
      await withProjects.close();
    }
  });

  it('persists project overview order', async () => {
    await ctx.store.upsertProject({
      id: 'p-order-a',
      owner: 'heey-global',
      repo: 'alpha',
      containerName: 'dev-heey-global--alpha',
      state: 'active',
    });
    await ctx.store.upsertProject({
      id: 'p-order-b',
      owner: 'heey-global',
      repo: 'beta',
      containerName: 'dev-heey-global--beta',
      state: 'active',
    });

    const res = await app.inject({
      method: 'PATCH',
      url: '/projects/order',
      payload: { ids: ['p-order-b', 'p-order-a'] },
    });
    expect(res.statusCode).toBe(200);
    const reordered: Array<{ id: string }> = res.json();
    expect(reordered.map((project) => project.id)).toEqual(['p-order-b', 'p-order-a']);

    const listed = await app.inject({ method: 'GET', url: '/projects' });
    const listedProjects: Array<{ id: string }> = listed.json();
    expect(listedProjects.map((project) => project.id)).toEqual(['p-order-b', 'p-order-a']);
  });

  it('rejects duplicate project ids when reordering', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/projects/order',
      payload: { ids: ['p1', 'p1'] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'duplicate project id' });
  });

  it('rejects stale partial project order payloads', async () => {
    await ctx.store.upsertProject({
      id: 'p-order-visible-a',
      owner: 'heey-global',
      repo: 'visible-a',
      containerName: 'dev-heey-global--visible-a',
      state: 'active',
    });
    await ctx.store.upsertProject({
      id: 'p-order-visible-b',
      owner: 'heey-global',
      repo: 'visible-b',
      containerName: 'dev-heey-global--visible-b',
      state: 'active',
    });

    const res = await app.inject({
      method: 'PATCH',
      url: '/projects/order',
      payload: { ids: ['p-order-visible-b'] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'project order must include every visible project exactly once',
    });
  });

  it('persists a project collapse state and reflects it on GET /projects', async () => {
    await ctx.store.upsertProject({
      id: 'p-collapse',
      owner: 'heey-global',
      repo: 'gamma',
      containerName: 'dev-heey-global--gamma',
      state: 'active',
    });

    const res = await app.inject({
      method: 'PATCH',
      url: '/projects/p-collapse/collapsed',
      payload: { collapsed: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: 'p-collapse', collapsed: true });

    const listed = await app.inject({ method: 'GET', url: '/projects' });
    const listedProjects: Array<{ id: string; collapsed?: boolean }> = listed.json();
    expect(listedProjects.find((project) => project.id === 'p-collapse')?.collapsed).toBe(true);
  });

  it('shows a fold at once even while the memoised fleet list is stale', async () => {
    await ctx.store.upsertProject({
      id: 'p-collapse-stale',
      owner: 'heey-global',
      repo: 'delta',
      containerName: 'dev-heey-global--delta',
      state: 'active',
    });
    // The memoised fleet list the embedded server serves for its cache window:
    // taken before the write, it still reports the group as open.
    const stale = await ctx.store.listProjects();
    const invalidateProjectList = vi.fn();
    const withStaleList = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      listProjects: () => Promise.resolve(stale),
      invalidateProjectList,
    });
    try {
      const res = await withStaleList.inject({
        method: 'PATCH',
        url: '/projects/p-collapse-stale/collapsed',
        payload: { collapsed: true },
      });
      expect(res.statusCode).toBe(200);
      // Echoing the stale list here is what folded overview groups back open.
      expect(res.json()).toMatchObject({ id: 'p-collapse-stale', collapsed: true });
      // Fold state no longer lives on the cached rows, so the cache can stay warm.
      expect(invalidateProjectList).not.toHaveBeenCalled();
      const listed: Array<{ id: string; collapsed?: boolean }> = (
        await withStaleList.inject({ method: 'GET', url: '/projects' })
      ).json();
      expect(listed.find((project) => project.id === 'p-collapse-stale')?.collapsed).toBe(true);
    } finally {
      await withStaleList.close();
    }
  });

  it('dismisses and restores Home items per session and project', async () => {
    await ctx.store.upsertProject({
      id: 'p-dismiss',
      owner: 'heey-global',
      repo: 'epsilon',
      containerName: 'dev-heey-global--epsilon',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-dismiss',
      worktree: '/wt/dismiss',
      model: 'm',
      projectId: 'p-dismiss',
    });
    const patch = (url: string, payload: unknown) =>
      app.inject({ method: 'PATCH', url, payload: payload as Record<string, unknown> });

    const dismissed = await patch('/sessions/s-dismiss/inbox-dismissed', {
      key: 'question:s-dismiss:abc',
      dismissed: true,
    });
    expect(dismissed.statusCode).toBe(200);
    expect(dismissed.json()).toEqual({
      id: 's-dismiss',
      inboxDismissed: ['question:s-dismiss:abc'],
    });
    const listed = (await app.inject({ method: 'GET', url: '/sessions' }))
      .json<Array<{ sessionId: string; inboxDismissed?: string[] }>>()
      .find((session) => session.sessionId === 's-dismiss');
    expect(listed?.inboxDismissed).toEqual(['question:s-dismiss:abc']);
    const detail = await app.inject({ method: 'GET', url: '/sessions/s-dismiss' });
    expect(detail.json()).toMatchObject({ inboxDismissed: ['question:s-dismiss:abc'] });
    // The project page lists its sessions too; a shared read mark there would
    // bring back unread dots another member cleared.
    const page = await app.inject({ method: 'GET', url: '/projects/p-dismiss' });
    expect(
      page
        .json<{ sessions: Array<{ sessionId: string; inboxDismissed?: string[] }> }>()
        .sessions.find((session) => session.sessionId === 's-dismiss')?.inboxDismissed,
    ).toEqual(['question:s-dismiss:abc']);
    await patch('/sessions/s-dismiss/inbox-dismissed', {
      key: 'question:s-dismiss:abc',
      dismissed: false,
    });
    expect((await app.inject({ method: 'GET', url: '/sessions/s-dismiss' })).json()).toMatchObject({
      inboxDismissed: [],
    });

    await patch('/projects/p-dismiss/inbox-dismissed', {
      key: 'health:p-dismiss:t',
      dismissed: true,
    });
    const projects: Array<{ id: string; inboxDismissed?: string[] }> = (
      await app.inject({ method: 'GET', url: '/projects' })
    ).json();
    expect(projects.find((project) => project.id === 'p-dismiss')?.inboxDismissed).toEqual([
      'health:p-dismiss:t',
    ]);
    // The project page reads the same project through its detail route; without
    // the person's state there, a dismissed health item would return on that page.
    expect(
      (await app.inject({ method: 'GET', url: '/projects/p-dismiss' })).json<{
        project: { inboxDismissed?: string[] };
      }>().project.inboxDismissed,
    ).toEqual(['health:p-dismiss:t']);
  });

  it('refuses Home item keys of another subject and unknown ids', async () => {
    await ctx.store.createSession({ sessionId: 's-dismiss-2', worktree: '/wt/d2', model: 'm' });
    const patch = (url: string, key: string) =>
      app.inject({ method: 'PATCH', url, payload: { key, dismissed: true } });
    // Another session's key, and a project kind on a session.
    expect(
      (await patch('/sessions/s-dismiss-2/inbox-dismissed', 'question:other')).statusCode,
    ).toBe(400);
    expect(
      (await patch('/sessions/s-dismiss-2/inbox-dismissed', 'health:s-dismiss-2')).statusCode,
    ).toBe(400);
    expect((await patch('/sessions/missing/inbox-dismissed', 'question:missing')).statusCode).toBe(
      404,
    );
    expect((await patch('/projects/missing/inbox-dismissed', 'health:missing')).statusCode).toBe(
      404,
    );
  });

  it('returns 404 when collapsing an unknown project', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/projects/does-not-exist/collapsed',
      payload: { collapsed: true },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'project not found' });
  });

  it('persists a session seen mark monotonically and reflects it on GET /sessions', async () => {
    await ctx.store.createSession({ sessionId: 's-seen', worktree: '/wt/s-seen', model: 'm' });
    await ctx.store.appendEvent('s-seen', { t: 'status', state: 'awaiting_input' });
    await ctx.store.appendEvent('s-seen', { t: 'text', delta: 'hi' });
    await ctx.store.appendEvent('s-seen', { t: 'text', delta: ' there' });

    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s-seen/seen',
      payload: { eventCount: 2, counterVersion: 'agent-text-v2' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ sessionId: 's-seen', lastSeenEventCount: 2 });

    // A stale mark must not move it backward.
    const stale = await app.inject({
      method: 'PATCH',
      url: '/sessions/s-seen/seen',
      payload: { eventCount: 1, counterVersion: 'agent-text-v2' },
    });
    expect(stale.json()).toMatchObject({ lastSeenEventCount: 2 });

    const listed = await app.inject({ method: 'GET', url: '/sessions' });
    const summary = listed
      .json<Array<{ sessionId: string; lastSeenEventCount?: number | null }>>()
      .find((session) => session.sessionId === 's-seen');
    expect(summary?.lastSeenEventCount).toBe(2);
  });

  it('updates listener snapshots without making session summaries unread', async () => {
    const sessionId = 's-listener-unread';
    await ctx.store.createSession({ sessionId, worktree: '/wt/listener', model: 'm' });
    await ctx.store.appendEvent(sessionId, { t: 'text', delta: 'read' });
    await app.inject({
      method: 'PATCH',
      url: `/sessions/${sessionId}/seen`,
      payload: { eventCount: 1, counterVersion: 'agent-text-v2' },
    });
    await ctx.store.appendEvent(sessionId, { t: 'dev_servers_changed', devServers: [] });
    const listed = await app.inject({ method: 'GET', url: '/sessions' });
    expect(
      listed.json<Array<{ sessionId: string }>>().find((s) => s.sessionId === sessionId),
    ).toMatchObject({
      eventCount: 1,
      lastSeenEventCount: 1,
    });
    const detail = await app.inject({ method: 'GET', url: `/sessions/${sessionId}` });
    expect(detail.json()).toMatchObject({
      eventCount: 1,
      lastSeenEventCount: 1,
      agentTextCounterVersion: 'agent-text-v2',
    });
    await ctx.store.appendEvent(sessionId, { t: 'text', delta: 'new message' });
    const unread = await app.inject({ method: 'GET', url: `/sessions/${sessionId}` });
    expect(unread.json()).toMatchObject({ eventCount: 2, lastSeenEventCount: 1 });
  });

  it('rejects stale all-event read marks without hiding unread messages', async () => {
    const sessionId = 's-stale-read-count';
    await ctx.store.createSession({ sessionId, worktree: '/wt/stale', model: 'm' });
    await ctx.store.appendEvent(sessionId, { t: 'text', delta: 'read' });
    await ctx.store.viewState.setSessionSeen(IMPLICIT_ADMIN, sessionId, 1);
    await ctx.store.appendEvent(sessionId, { t: 'dev_servers_changed', devServers: [] });
    await ctx.store.appendEvent(sessionId, { t: 'text', delta: 'unread' });
    const stale = await app.inject({
      method: 'PATCH',
      url: `/sessions/${sessionId}/seen`,
      payload: { eventCount: 3, counterVersion: 'agent-text-v2' },
    });
    expect(stale.statusCode).toBe(409);
    expect(
      (await ctx.store.viewState.sessionView(IMPLICIT_ADMIN, sessionId)).lastSeenEventCount,
    ).toBe(1);
    // The legacy count can also overlap the new count; an upper bound cannot detect it.
    const overlapping = await app.inject({
      method: 'PATCH',
      url: `/sessions/${sessionId}/seen`,
      payload: { eventCount: 2 },
    });
    expect(overlapping.statusCode).toBe(409);
    expect(
      (await ctx.store.viewState.sessionView(IMPLICIT_ADMIN, sessionId)).lastSeenEventCount,
    ).toBe(1);
    const oldVersion = await app.inject({
      method: 'PATCH',
      url: `/sessions/${sessionId}/seen`,
      payload: { eventCount: 2, counterVersion: 'dev-servers-excluded-v1' },
    });
    expect(oldVersion.statusCode).toBe(409);
    expect(
      (await ctx.store.viewState.sessionView(IMPLICIT_ADMIN, sessionId)).lastSeenEventCount,
    ).toBe(1);
    const valid = await app.inject({
      method: 'PATCH',
      url: `/sessions/${sessionId}/seen`,
      payload: { eventCount: 2, counterVersion: 'agent-text-v2' },
    });
    expect(valid.statusCode).toBe(200);
    expect(valid.json()).toMatchObject({ lastSeenEventCount: 2 });
  });

  it('returns 404 when marking an unknown session seen', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/does-not-exist/seen',
      payload: { eventCount: 1, counterVersion: 'agent-text-v2' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: expect.stringContaining('not found') });
  });

  it('persists a resolved release, keeps it on a cold lookup, and clears it on a confirmed 404', async () => {
    await ctx.store.upsertProject({
      id: 'p-rel',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    // Drives the fake latestRelease dep through its tristate: a summary, then
    // UNKNOWN (undefined), then CONFIRMED-none (null).
    let latest: ReleaseSummary | null | undefined = {
      tag: 'v1.4.0',
      name: 'Release 1.4.0',
      url: 'https://github.com/heey-global/verity/releases/tag/v1.4.0',
      publishedAt: '2026-07-01T10:00:00Z',
    };
    const withRelease = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      latestRelease: () => latest,
      refreshLatestRelease: () => Promise.resolve(latest),
    });
    try {
      // Resolved → persisted to the row AND served on the wire.
      const first = await withRelease.inject({ method: 'GET', url: '/projects' });
      expect(first.json()[0]).toMatchObject({
        latestReleaseTag: 'v1.4.0',
        latestReleaseName: 'Release 1.4.0',
        latestReleaseUrl: 'https://github.com/heey-global/verity/releases/tag/v1.4.0',
        latestReleasePublishedAt: '2026-07-01T10:00:00Z',
      });
      expect((await ctx.store.getProject('p-rel'))?.latestReleaseTag).toBe('v1.4.0');

      // Detail view also refreshes/persists; it must not depend on the overview
      // being opened first after a release changes.
      latest = {
        tag: 'v1.5.0',
        name: 'Release 1.5.0',
        url: 'https://github.com/heey-global/verity/releases/tag/v1.5.0',
        publishedAt: '2026-07-02T10:00:00Z',
      };
      const detail = await withRelease.inject({ method: 'GET', url: '/projects/p-rel' });
      expect(detail.json().project).toMatchObject({
        latestReleaseTag: 'v1.5.0',
        latestReleaseName: 'Release 1.5.0',
      });
      expect((await ctx.store.getProject('p-rel'))?.latestReleaseTag).toBe('v1.5.0');

      // Cold/unknown (undefined) → keep serving the persisted value; no clear.
      latest = undefined;
      const second = await withRelease.inject({ method: 'GET', url: '/projects' });
      expect(second.json()[0]).toMatchObject({ latestReleaseTag: 'v1.5.0' });
      expect((await ctx.store.getProject('p-rel'))?.latestReleaseTag).toBe('v1.5.0');

      // Confirmed no release (null — e.g. the release was deleted on GitHub) →
      // the stale persisted tag is cleared rather than pinned forever.
      latest = null;
      const third = await withRelease.inject({ method: 'GET', url: '/projects' });
      expect(third.json()[0]).toMatchObject({ latestReleaseTag: null });
      expect((await ctx.store.getProject('p-rel'))?.latestReleaseTag).toBeNull();
    } finally {
      await withRelease.close();
    }
  });

  it('falls back to the awaited release provider when the nonblocking cache is unknown', async () => {
    await ctx.store.upsertProject({
      id: 'p-async-rel',
      owner: 'heey-global',
      repo: 'sample-app-automation',
      containerName: 'dev-example-org-sample-app-automation',
      state: 'active',
    });
    const withRelease = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      latestRelease: () => undefined,
      refreshLatestRelease: () =>
        Promise.resolve({
          tag: 'v1.12.7',
          name: 'Release 1.12.7',
          url: 'https://github.com/example-org/sample-app-automation/releases/tag/v1.12.7',
          publishedAt: '2026-07-04T10:00:00Z',
        }),
    });
    try {
      const res = await withRelease.inject({ method: 'GET', url: '/projects' });
      expect(res.json()[0]).toMatchObject({ latestReleaseTag: 'v1.12.7' });
      expect((await ctx.store.getProject('p-async-rel'))?.latestReleaseTag).toBe('v1.12.7');
    } finally {
      await withRelease.close();
    }
  });
});

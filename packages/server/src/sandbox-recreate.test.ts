import { afterEach, expect, it, vi } from 'vitest';
import type { ManagedDevServerManager } from './managed-dev-server-manager.js';
import { ProvisioningError, ProvisioningWarning } from './provisioner.js';
import {
  AVAILABLE_SANDBOX_UPDATE,
  bus,
  conductor,
  ctx,
  isBusy,
} from './server-fixture.test-helper.js';
import type { SandboxUpdateStatus } from './sandbox-updates.js';
import { buildServer } from './server.js';

afterEach(() => void isBusy.mockReturnValue(false));

async function setup(id: string) {
  await ctx.store.upsertProject({
    id,
    owner: 'test',
    repo: id,
    containerName: id,
    state: 'active',
  });
  await ctx.store.createSession({
    sessionId: id,
    projectId: id,
    worktree: '/work',
    model: 'claude-opus-4-8',
    name: 'Improve navigation',
  });
  const servers = { running: false, unverified: false };
  const updates: { status: SandboxUpdateStatus } = { status: AVAILABLE_SANDBOX_UPDATE };
  const recreateContainer = vi.fn(async () => (await ctx.store.getProject(id))!);
  const deprovision = vi.fn(async () => (await ctx.store.getProject(id))!);
  const server = buildServer({
    eventStore: ctx.store,
    bus,
    conductor,
    deprovisioner: { deprovision },
    provisioner: {
      provision: vi.fn(async () => (await ctx.store.getProject(id))!),
      recreateContainer,
      sandboxUpdateStates: () => new Map(),
    },
    sandboxUpdates: {
      status: async () => updates.status,
      statusAll: async (projects) =>
        new Map(projects.map((project) => [project.id, updates.status])),
    },
    managedDevServerManager: {
      hasRunningServers: () => servers.running,
      hasUnverifiedServers: () => servers.unverified,
      hasRunningSessionServers: () => false,
      refreshLiveness: async () => undefined,
      view: async () => [],
    } as unknown as ManagedDevServerManager,
  });
  const lifecycle = async () =>
    (await server.inject({ method: 'GET', url: `/projects/${id}` })).json<{
      project: { sandboxUpdate: SandboxUpdateStatus };
    }>().project.sandboxUpdate.lifecycle!;
  const update = async (payload: Record<string, unknown> = {}) =>
    server.inject({
      method: 'POST',
      url: `/verity-control/projects/${id}/recreate-container`,
      payload: { interruptServices: true, waitForActivity: true, ...payload },
    });
  return { server, deprovision, servers, updates, recreateContainer, lifecycle, update };
}

// Observed on a project with running dev servers: "activity could not be
// confirmed idle — wait for verification, then recreate", answered as an error.
it('waits for unverified activity and updates by itself once it is verified', async () => {
  const t = await setup('waits');
  try {
    t.servers.unverified = true;
    const { confirmation } = await t.lifecycle();
    const response = await t.update({ confirmation });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ waiting: true });
    expect(t.recreateContainer).not.toHaveBeenCalled();
    expect(await t.lifecycle()).toMatchObject({ phase: 'waiting', check: { state: 'checking' } });
    expect((await ctx.store.sandboxUpdateState.pending.list()).has('waits')).toBe(true);
    t.servers.unverified = false;
    await vi.waitFor(() => expect(t.recreateContainer).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    await vi.waitFor(async () =>
      expect((await ctx.store.sandboxUpdateState.pending.list()).size).toBe(0),
    );
  } finally {
    await t.server.close();
  }
});

it('gives up the wait, without touching the sandbox, when a session starts working', async () => {
  const t = await setup('turn-starts');
  try {
    t.servers.unverified = true;
    expect((await t.update()).statusCode).toBe(200);
    t.servers.unverified = false;
    isBusy.mockReturnValue(true);
    await vi.waitFor(
      async () => {
        const flow = await t.lifecycle();
        expect(flow).toMatchObject({
          phase: 'waiting',
          primaryAction: 'stop',
          names: ['Improve navigation'],
        });
        expect(flow.check).toBeUndefined();
      },
      { timeout: 5_000 },
    );
    expect(t.recreateContainer).not.toHaveBeenCalled();
  } finally {
    await t.server.close();
  }
});

it('waits too when activity becomes unverifiable right before the switch', async () => {
  const t = await setup('late-refusal');
  try {
    t.recreateContainer.mockImplementationOnce(async () => {
      t.servers.unverified = true;
      throw new ProvisioningError('project late-refusal is busy; automatic repair deferred');
    });
    const response = await t.update();
    expect(response.statusCode).toBe(200);
    expect((await t.lifecycle()).check?.state).toBe('checking');
    t.servers.unverified = false;
    await vi.waitFor(() => expect(t.recreateContainer).toHaveBeenCalledTimes(2), {
      timeout: 5_000,
    });
  } finally {
    await t.server.close();
  }
});

it('never cancels a turn through the dev-server action', async () => {
  const t = await setup('server-only');
  try {
    isBusy.mockReturnValue(true);
    const response = await t.update({ confirmation: (await t.lifecycle()).confirmation });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'project_active' });
    expect(t.recreateContainer).not.toHaveBeenCalled();
  } finally {
    await t.server.close();
  }
});

// Callers that apply settings read any success as "applied".
it('refuses, rather than waits, for a caller that cannot show a wait', async () => {
  const t = await setup('no-opt-in');
  try {
    t.servers.unverified = true;
    const response = await t.update({ waitForActivity: false });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'project_active' });
    expect((await ctx.store.sandboxUpdateState.pending.list()).size).toBe(0);
  } finally {
    await t.server.close();
  }
});

it('does not restart a sandbox that was updated while the request waited', async () => {
  const t = await setup('already-current');
  try {
    t.servers.unverified = true;
    await t.update();
    t.updates.status = { ...AVAILABLE_SANDBOX_UPDATE, state: 'current' };
    t.servers.unverified = false;
    await vi.waitFor(
      async () => expect((await ctx.store.sandboxUpdateState.pending.list()).size).toBe(0),
      { timeout: 5_000 },
    );
    expect(t.recreateContainer).not.toHaveBeenCalled();
  } finally {
    await t.server.close();
  }
});

it('keeps a waiting rebuild a rebuild, and shows warnings nobody accepted', async () => {
  const t = await setup('rebuild-warning');
  try {
    // Up to date: only an update has nothing left to do then.
    t.updates.status = { ...AVAILABLE_SANDBOX_UPDATE, state: 'current' };
    t.servers.unverified = true;
    t.recreateContainer.mockRejectedValue(new ProvisioningWarning(['Runs as root.']));
    await t.update({ forceRebuild: true });
    expect(await t.lifecycle()).toMatchObject({ phase: 'waiting', request: 'rebuild' });
    t.servers.unverified = false;
    await vi.waitFor(
      async () =>
        expect(await t.lifecycle()).toMatchObject({
          phase: 'failed',
          request: 'rebuild',
          primaryAction: 'retry',
        }),
      { timeout: 5_000 },
    );
    expect(t.recreateContainer).toHaveBeenCalledWith(
      'rebuild-warning',
      expect.objectContaining({ forceRebuild: true, confirmWarnings: false }),
    );
  } finally {
    await t.server.close();
  }
});

it.each([
  ['a session started', 'rebuild-turn', async () => void isBusy.mockReturnValue(true)],
  [
    'another update is switching',
    'rebuild-switch',
    () => ctx.store.updateProjectState('rebuild-switch', 'container_starting'),
  ],
])('answers a waiting rebuild when %s first', async (_what, id, overtake) => {
  const t = await setup(id);
  try {
    t.updates.status = { ...AVAILABLE_SANDBOX_UPDATE, state: 'current' };
    t.servers.unverified = true;
    await t.update({ forceRebuild: true });
    t.servers.unverified = false;
    await overtake();
    await vi.waitFor(
      async () =>
        expect(await t.lifecycle()).toMatchObject({
          phase: 'failed',
          request: 'rebuild',
          reasonCode: 'overtaken',
          primaryAction: 'retry',
        }),
      { timeout: 5_000 },
    );
    expect(t.recreateContainer).not.toHaveBeenCalled();
  } finally {
    await t.server.close();
  }
});

// The provisioner asks once more right before it retires the running sandbox.
it('never agrees to a switch while activity is unverified', async () => {
  const t = await setup('last-look');
  try {
    let agreed: boolean | undefined;
    t.recreateContainer.mockImplementationOnce((async (
      _id: string,
      options: { checkActivity: () => Promise<boolean> },
    ) => {
      t.servers.unverified = true;
      agreed = await options.checkActivity();
      throw new ProvisioningError(
        'Project activity changed. Review the sandbox and confirm again.',
      );
    }) as never);
    const { confirmation } = await t.lifecycle();
    expect((await t.update({ confirmation, interruptServices: false })).json()).toMatchObject({
      waiting: true,
    });
    expect(agreed).toBe(false);
  } finally {
    await t.server.close();
  }
});

it('drops an unanswered rebuild once the project is repaired', async () => {
  const t = await setup('repaired');
  try {
    t.servers.unverified = true;
    await t.update({ forceRebuild: true });
    await ctx.store.updateProjectState('repaired', 'failed', 'stopped');
    const repair = await t.server.inject({ method: 'POST', url: '/projects/repaired/repair' });
    expect(repair.statusCode).toBe(202);
    expect((await ctx.store.sandboxUpdateState.pending.list()).size).toBe(0);
  } finally {
    await t.server.close();
  }
});

// Teardown marks the project `failed` before it hides it, a state that otherwise
// may be updated: the container would come back after the deletion.
it('does not update a project that is being deleted', async () => {
  const t = await setup('deleted');
  try {
    t.servers.unverified = true;
    await t.update();
    let finish!: () => void;
    t.deprovision.mockImplementationOnce(async () => {
      await ctx.store.updateProjectState('deleted', 'failed');
      await new Promise<void>((resolve) => (finish = resolve));
      return (await ctx.store.getProject('deleted'))!;
    });
    const deletion = t.server.inject({ method: 'DELETE', url: '/projects/deleted' });
    await vi.waitFor(() => expect(t.deprovision).toHaveBeenCalled());
    t.servers.unverified = false;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(t.recreateContainer).not.toHaveBeenCalled();
    expect((await ctx.store.sandboxUpdateState.pending.list()).size).toBe(0);
    finish();
    await deletion;
  } finally {
    await t.server.close();
  }
});

it('does not build a rebuild again for every late refusal', async () => {
  const t = await setup('rebuild-late');
  try {
    t.recreateContainer.mockRejectedValue(
      new ProvisioningError('project rebuild-late is busy; automatic repair deferred'),
    );
    expect((await t.update({ forceRebuild: true })).json()).toMatchObject({
      code: 'update_changed',
    });
    t.servers.unverified = true;
    await t.update({ forceRebuild: true });
    t.servers.unverified = false;
    await vi.waitFor(
      async () => expect(await t.lifecycle()).toMatchObject({ reasonCode: 'overtaken' }),
      { timeout: 5_000 },
    );
    expect(t.recreateContainer).toHaveBeenCalledTimes(2);
  } finally {
    await t.server.close();
  }
});

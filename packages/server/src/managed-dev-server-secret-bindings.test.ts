import { builtinSecretUnavailable, createLocalSecretAccess } from './secret-access.js';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import type { ProjectRecord } from '@verity/store';
import type { SecretApprovalCard } from '@verity/secret-contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListeningProcess } from './listening-ports.js';
import type { LocalPreviewShare } from './local-preview-manager.js';
import {
  createManagedDevServerSecretResolver,
  managedDevServerDeliverySnapshot,
  managedDevServerProviderSnapshot,
  managedRunProviderCurrent,
} from './managed-dev-server-secrets.js';
import { createSecretDestinationPolicy } from './secret-destination-policy.js';
import {
  ManagedDevServerError,
  ManagedDevServerManager,
  type ManagedDevServerRuntime,
  type ManagedLocalShares,
} from './managed-dev-server-manager.js';
import { NO_DEV_SERVER_PLACEHOLDERS } from './managed-dev-server-placeholders.test-helper.js';
import { SecretPlaceholderUnavailableError } from './trusted-cli-placeholders.js';
import { createManagedDevServerPlaceholders } from './managed-dev-server-placeholders.js';

let ctx: TestDb;

beforeAll(async () => {
  ctx = await createTestDb();
});

afterAll(async () => ctx.close());

/** A sandbox in memory: started instances listen once `listen()` is called. */
function fakeSandbox() {
  const alive = new Map<string, { exitCode: number | null; alive: boolean }>();
  const listeners: ListeningProcess[] = [];
  const started: Array<{
    instanceId: string;
    command: string;
    workdir: string;
    env: Record<string, string>;
    secrets?: { env: string; value: string }[];
    egressProxy?: true;
  }> = [];
  const stop = vi.fn<ManagedDevServerRuntime['stopManagedServer']>(async (_project, instanceId) => {
    alive.set(instanceId, { alive: false, exitCode: 143 });
    for (let i = listeners.length - 1; i >= 0; i--)
      if (listeners[i]!.instanceId === instanceId) listeners.splice(i, 1);
  });
  const runtime: ManagedDevServerRuntime = {
    startManagedServer: vi.fn<ManagedDevServerRuntime['startManagedServer']>(
      async (_project, input) => {
        started.push(input);
        alive.set(input.instanceId, { alive: true, exitCode: null });
        return { ok: true as const };
      },
    ),
    stopManagedServer: stop,
    managedServerStatus: vi.fn<ManagedDevServerRuntime['managedServerStatus']>(
      async (_project, instanceId) => alive.get(instanceId) ?? { alive: false, exitCode: null },
    ),
    managedServerLogs: vi.fn<ManagedDevServerRuntime['managedServerLogs']>(
      async () => 'log line\n',
    ),
    listListeningProcesses: vi.fn<ManagedDevServerRuntime['listListeningProcesses']>(async () => [
      ...listeners,
    ]),
  };
  const listen = (instanceId: string, port: number) =>
    listeners.push({
      port,
      bind: 'any',
      pid: 1,
      cwd: '/work',
      command: 'node',
      instanceId,
      sessionId: 's1',
    });
  const crash = (instanceId: string, exitCode: number) => {
    alive.set(instanceId, { alive: false, exitCode });
    for (let i = listeners.length - 1; i >= 0; i--)
      if (listeners[i]!.instanceId === instanceId) listeners.splice(i, 1);
  };
  const recreate = () => {
    alive.clear();
    listeners.splice(0);
  };
  return { runtime, stop, started, listen, crash, recreate, listeners };
}

function fakeShares() {
  const shares: LocalPreviewShare[] = [];
  const ports = new Map<string, number>();
  const create = vi.fn<ManagedLocalShares['create']>(async (sessionId, input) => {
    const share = {
      id: `local-${String(input.networkPort)}`,
      url: `http://verity.local:${String(input.networkPort)}`,
      projectId: 'p1',
      sessionId,
      targetPort: input.targetPort,
      staticPath: null,
      expiresAt: new Date(Date.now() + input.ttlSeconds * 1000),
    };
    shares.push(share);
    ports.set(share.id, input.networkPort);
    return share;
  });
  const local: ManagedLocalShares = {
    create,
    stop: async (id) => {
      const index = shares.findIndex((share) => share.id === id);
      if (index >= 0) shares.splice(index, 1);
      return index >= 0;
    },
    list: (sessionId) => shares.filter((share) => share.sessionId === sessionId),
    heldPorts: () => new Map(shares.map((share) => [ports.get(share.id)!, share])),
    portOf: (id) => ports.get(id),
  };
  return { local, create, shares };
}

let now = Date.parse('2026-10-05T10:00:00Z');

let sandbox: ReturnType<typeof fakeSandbox>;

let shares: ReturnType<typeof fakeShares>;

let manager: ManagedDevServerManager;

let supervisionReady = true;

beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.store.upsertProject({
    id: 'p1',
    owner: 'local',
    repo: 'demo',
    containerName: 'sandbox',
    state: 'active',
  });
  await ctx.store.createSession({
    sessionId: 's1',
    worktree: '/clone/s1',
    model: 'm',
    projectId: 'p1',
  });
  await ctx.store.createSession({
    sessionId: 's2',
    worktree: '/clone/s2',
    model: 'm',
    projectId: 'p1',
  });
  sandbox = fakeSandbox();
  shares = fakeShares();
  supervisionReady = true;
  manager = new ManagedDevServerManager({
    store: ctx.store,
    runtime: sandbox.runtime,
    canSupervise: () => supervisionReady,
    localShares: shares.local,
    networkPorts: [8100, 8101],
    sandboxWorktree: (_project: ProjectRecord, worktree: string) =>
      worktree.replace('/clone', '/work'),
    now: () => now,
  });
});

afterEach(() => manager.close());

const instanceOf = async (sessionId = 's1') => (await manager.view(sessionId))[0]!.instance!;

describe('managed servers with secret bindings', () => {
  const secretBindings = [{ secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' }];
  let projectBindings: typeof ctx.store.projectDopplerBindings;
  const withResolver = async (
    resolveSecrets: NonNullable<
      ConstructorParameters<typeof ManagedDevServerManager>[0]['resolveSecrets']
    >,
    agentPerson?: (sessionId: string) => Promise<string | null | undefined>,
    localShares?: ManagedLocalShares,
    wakeSandbox?: () => Promise<void>,
    extra: Partial<ConstructorParameters<typeof ManagedDevServerManager>[0]> = {},
  ) => {
    await manager.close();
    projectBindings = ctx.store.projectDopplerBindings;
    if (!(await projectBindings.list('p1')).length)
      await ctx.store.updateProjectSettings('p1', {
        dopplerProject: 'test',
        dopplerConfig: 'test',
      });
    manager = new ManagedDevServerManager({
      store: ctx.store,
      runtime: sandbox.runtime,
      resolveSecrets,
      ...(agentPerson !== undefined ? { agentPerson } : {}),
      ...(localShares !== undefined ? { localShares } : {}),
      ...(wakeSandbox !== undefined ? { wakeSandbox } : {}),
      // As composed: the approval names the secrets that go out in plaintext (ADR 0036).
      providerSnapshot: async (projectId, bindings) =>
        managedDevServerDeliverySnapshot(
          createSecretDestinationPolicy(ctx.store),
          await projectBindings.list(projectId),
          bindings,
        ),
      networkPorts: [8100, 8101],
      sandboxWorktree: (_project, worktree) => worktree.replace('/clone', '/work'),
      now: () => now,
      ...extra,
    });
  };

  // ADR 0036: placeholders live only in the Server that issued them. After it restarts,
  // a running server whose secrets have destinations starts again with fresh ones.
  it('restarts a running server that holds no renewed placeholders after a Server restart', async () => {
    const resolveSecrets = vi.fn(async () => [{ env: 'API_KEY', value: 'verity-ph-x' }]);
    let restartDue = false;
    // As the real check answers: due, every time it is asked, until a start resolves
    // fresh placeholders.
    const placeholderRestartDue = vi.fn(
      async () => restartDue && resolveSecrets.mock.calls.length < 2,
    );
    await withResolver(resolveSecrets, undefined, undefined, undefined, {
      placeholderRestartDue,
    });
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    await manager.approve('s1', 'api', {
      command: entry.command,
      workdir: '.',
      secretBindings,
      providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
    });
    await manager.start('s1', 'api', 'agent');
    const run = sandbox.started[0]!;
    sandbox.listen(run.instanceId, Number(run.env.PORT));
    await manager.tick();
    expect((await instanceOf()).state).toBe('running');
    expect(sandbox.stop).not.toHaveBeenCalled();

    restartDue = true;
    placeholderRestartDue.mockClear();
    await manager.tick();
    expect(placeholderRestartDue).toHaveBeenCalledWith(
      expect.objectContaining({ id: run.instanceId }),
      expect.anything(),
    );
    expect(sandbox.stop).toHaveBeenCalledWith(expect.anything(), run.instanceId);
    expect(sandbox.started).toHaveLength(2);
    expect(resolveSecrets).toHaveBeenCalledTimes(2);
  });

  // The pieces as the Server composes them: a stop the manager issues while restarting
  // must not revoke the placeholders that restart was just given.
  it('restarts a placeholder server behind the connector with fresh placeholders', async () => {
    let issued = 0;
    const revoked: string[] = [];
    const destinations = {
      destinationsOf: async (_sources: unknown, references: readonly string[]) =>
        new Map(references.map((reference) => [reference, ['api.example.com']])),
    };
    const placeholders = createManagedDevServerPlaceholders({
      placeholders: {
        deliver: async (input) => {
          const placeholder = `verity-ph-${String(++issued)}`;
          const map = new Map(input.references.map((reference) => [reference, placeholder]));
          return {
            placeholders: map,
            delivered: [...map.keys()].map((reference) => ({
              reference,
              destinations: ['api.example.com'],
            })),
            release: async () => {
              revoked.push(placeholder);
            },
          };
        },
      },
      destinations,
      store: ctx.store,
      peerFingerprint: async () => 'c'.repeat(64),
      getProjectBindings: (projectId) => projectBindings.list(projectId),
    });
    const runtime = placeholders.guard({
      ...sandbox.runtime,
      supportsManagedPlaceholders: async () => true,
    });
    await withResolver(
      createManagedDevServerSecretResolver({
        getProjectBindings: (projectId) => ctx.store.projectDopplerBindings.list(projectId),
        secretAccess: createLocalSecretAccess(async () => Buffer.from('plaintext-value')),
        placeholders,
        destinations,
      }),
      undefined,
      undefined,
      undefined,
      {
        runtime,
        providerSnapshot: async (projectId, bindings) =>
          managedDevServerDeliverySnapshot(
            destinations,
            await projectBindings.list(projectId),
            bindings,
          ),
        placeholderRestartDue: (instance, target) => placeholders.restartDue(instance, target),
        releaseSecrets: (instanceId) => placeholders.release(instanceId),
      },
    );
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    await manager.approve('s1', 'api', {
      command: entry.command,
      workdir: '.',
      secretBindings,
      providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
    });
    await manager.start('s1', 'api', 'agent');
    await manager.restart('s1', 'api', 'agent');
    expect(sandbox.started.map((run) => [run.secrets, run.egressProxy])).toEqual([
      [[{ env: 'API_KEY', value: 'verity-ph-1' }], true],
      [[{ env: 'API_KEY', value: 'verity-ph-2' }], true],
    ]);
    expect(revoked).toEqual(['verity-ph-1']);
    expect((await instanceOf()).state).toBe('starting');
  });

  it('tells why a server whose secrets need placeholders did not start', async () => {
    const reason = new SecretPlaceholderUnavailableError(
      ['ATTENDEE_API_KEY'],
      "this project's Sandbox has no egress identity to exchange them",
      'No server was started',
    );
    const releaseSecrets = vi.fn(async () => undefined);
    await withResolver(
      async () => {
        throw reason;
      },
      undefined,
      undefined,
      undefined,
      { releaseSecrets },
    );
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    await manager.approve('s1', 'api', {
      command: entry.command,
      workdir: '.',
      secretBindings,
      providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
    });
    await manager.start('s1', 'api', 'agent');
    expect(sandbox.started).toEqual([]);
    expect(await instanceOf()).toMatchObject({ state: 'crashed', detail: reason.message });
    // Whatever was issued before the start was abandoned ends now, not at the next renewal.
    expect(releaseSecrets).toHaveBeenCalledWith((await instanceOf()).id);
  });

  it('checks a managed server’s requested secrets for both the turn and the approver', async () => {
    await manager.close();
    let turnPerson: string | undefined = 'member';
    const authorizeBuiltinSecrets = vi.fn<
      NonNullable<
        ConstructorParameters<typeof ManagedDevServerManager>[0]['authorizeBuiltinSecrets']
      >
    >(async (_projectId, bindings, resolvePerson) => {
      if (!bindings.some((entry) => entry.secretAlias === secretBindings[0]!.secretAlias))
        return undefined;
      if ((await resolvePerson()) !== 'owner')
        throw builtinSecretUnavailable(
          secretBindings[0]!.secretAlias,
          'is unavailable to this person',
        );
      return 'execute';
    });
    await ctx.db
      .insertInto('users')
      .values({ id: 'owner', role: 'member', status: 'active' })
      .execute();
    await ctx.db
      .insertInto('project_memberships')
      .values({
        project_id: 'p1',
        user_id: 'owner',
        can_read: true,
        can_execute: true,
        can_code: false,
        can_manage: false,
      })
      .execute();
    manager = new ManagedDevServerManager({
      store: ctx.store,
      runtime: sandbox.runtime,
      agentPerson: async () => turnPerson,
      authorizeBuiltinSecrets,
      providerSnapshot: async (_projectId, bindings) =>
        managedDevServerProviderSnapshot(
          [
            {
              storage: 'builtin',
              id: 'safe-secret:safe1',
              secretId: 'safe1',
              name: secretBindings[0]!.secretAlias,
              version: 1,
              usable: true,
            },
          ],
          bindings,
        ),
      networkPorts: [8100, 8101],
      sandboxWorktree: (_project, worktree) => worktree,
    });
    const config = { name: 'api', command: 'node server.mjs', secretBindings };
    await expect(manager.add('s1', config)).rejects.toMatchObject({ statusCode: 403 });
    expect(await manager.view('s1')).toEqual([]);
    turnPerson = 'owner';
    const entry = await manager.add('s1', config);
    const seen = {
      ...config,
      workdir: '.',
      providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
    };
    await expect(
      manager.approve('s1', entry.id, seen, { approvedBy: 'member' }),
    ).rejects.toMatchObject({
      statusCode: 403,
    });
    expect((await ctx.store.managedDevServers.get(entry.id))?.approved).toBe(false);
    await manager.approve('s1', entry.id, seen, { approvedBy: 'owner' });
    expect((await ctx.store.managedDevServers.get(entry.id))?.approvedBy).toBe('owner');
    await expect(manager.start('s1', entry.id, 'agent', { person: 'member' })).rejects.toThrow(
      'different sandbox',
    );
    turnPerson = 'member';
    const hiddenRefusal = {
      statusCode: 403,
      message: 'You cannot use one or more secrets required by this server.',
    };
    await expect(manager.start('s1', entry.id, 'agent')).rejects.toMatchObject(hiddenRefusal);
    await expect(manager.update('s1', entry.id, { command: 'node new.mjs' })).rejects.toMatchObject(
      hiddenRefusal,
    );
    const instance = await ctx.store.managedDevServers.ensureInstance({
      serverId: entry.id,
      sessionId: 's1',
      sandboxPorts: [41000],
    });
    await ctx.store.managedDevServers.updateInstance(instance.id, { state: 'running' });
    await expect(manager.setLocal('s1', entry.id, true, 'member')).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(sandbox.stop).not.toHaveBeenCalled();
    expect(sandbox.started).toEqual([]);
    await ctx.store.managedDevServers.updateInstance(instance.id, {
      lastRunUserId: 'owner',
      lastRunSecretBindings: secretBindings,
    });
    await expect(manager.logs('s1', entry.id, 'member')).rejects.toMatchObject({ statusCode: 403 });
    await expect(manager.logs('s1', entry.id, 'owner')).resolves.toEqual(expect.any(String));

    turnPerson = undefined;
    const dopplerConfig = {
      ...config,
      name: 'doppler',
      secretBindings: [{ env: 'TOKEN', secretAlias: 'app/dev/TOKEN' }],
    };
    await expect(manager.add('s1', dopplerConfig, 'member')).resolves.toMatchObject({
      name: 'doppler',
    });

    // A store outage is retryable; recovery stops only on a 403 or a changed approval.
    turnPerson = undefined;
    authorizeBuiltinSecrets.mockImplementationOnce(async (_p, _b, resolvePerson) => {
      await resolvePerson();
      return undefined;
    });
    const noTurn = manager.update('s1', entry.id, { command: 'node again.mjs' });
    await expect(noTurn).rejects.not.toMatchObject({ statusCode: 503 });
    authorizeBuiltinSecrets.mockRejectedValueOnce(new Error('connection reset'));
    await expect(
      manager.update('s1', entry.id, { command: 'node again.mjs' }),
    ).rejects.toMatchObject({ statusCode: 503 });
  });

  it('does not launch when the queued approval changes while the sandbox wakes', async () => {
    const resolve = vi.fn(async () => [{ env: 'API_KEY', value: 'synthetic' }]);
    await withResolver(resolve, undefined, undefined, async () => {});
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    const approve = async () => {
      await manager.approve('s1', 'api', {
        command: entry.command,
        workdir: '.',
        secretBindings,
        providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
      });
    };
    await approve();
    await ctx.store.updateProjectState('p1', 'sleeping');
    await manager.start('s1', 'api', 'operator');
    await ctx.store.updateProjectSettings('p1', { dopplerConfig: 'other' });
    await approve();
    await ctx.store.updateProjectState('p1', 'active');
    await manager.tick();
    expect(sandbox.started).toHaveLength(0);
    expect(resolve).not.toHaveBeenCalled();
    expect((await instanceOf()).state).toBe('stopped');
  });

  it('rejects a provider change between display and confirmation without saving approval', async () => {
    await ctx.store.updateProjectSettings('p1', {
      dopplerProject: 'demo',
      dopplerConfig: 'staging',
    });
    const resolveSecrets = vi.fn(async () => [{ env: 'API_KEY', value: 'synthetic' }]);
    await withResolver(resolveSecrets);
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    const seen = {
      command: entry.command,
      workdir: '.',
      secretBindings,
      providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
    };
    await ctx.store.updateProjectSettings('p1', { dopplerConfig: 'production' });
    await expect(manager.approve('s1', 'api', seen)).rejects.toThrow('provider');
    expect(await ctx.store.managedDevServers.approvedProviderAuthority(entry.id)).toBeUndefined();
    expect(resolveSecrets).not.toHaveBeenCalled();
    expect(sandbox.started).toHaveLength(0);
    const refreshed = (await manager.view('s1'))[0]!;
    expect(refreshed.providerSnapshot).toMatchObject({
      provider: 'doppler',
      project: 'demo',
      config: 'production',
    });
    await manager.approve('s1', 'api', { ...seen, providerSnapshot: refreshed.providerSnapshot });
    await manager.start('s1', 'api', 'agent');
    expect(sandbox.started).toHaveLength(1);
  });

  for (const failure of ['missing-snapshot', 'missing-provider', 'lookup-error'] as const) {
    it(`does not save approval with ${failure}`, async () => {
      await withResolver(async () => []);
      const entry = await manager.add('s1', {
        name: 'api',
        command: 'node server.mjs',
        secretBindings,
      });
      const seen = {
        command: entry.command,
        workdir: '.',
        secretBindings,
        ...(failure === 'missing-snapshot'
          ? {}
          : { providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot }),
      };
      if (failure === 'lookup-error' || failure === 'missing-provider') {
        await manager.close();
        manager = new ManagedDevServerManager({
          store: ctx.store,
          runtime: sandbox.runtime,
          providerSnapshot: async () => {
            if (failure === 'lookup-error') throw new Error('private diagnostic');
            return undefined;
          },
          networkPorts: [8100],
          sandboxWorktree: (_project, worktree) => worktree,
        });
      }
      await expect(manager.approve('s1', 'api', seen)).rejects.toThrow('provider');
      expect(await ctx.store.managedDevServers.approvedProviderAuthority(entry.id)).toBeUndefined();
      expect(sandbox.started).toHaveLength(0);
    });
  }

  // A provider change must not launch a process with stale secret authority.
  for (const change of ['unchanged', 'during-resolution'] as const) {
    const check = it;
    check(
      `rechecks provider binding before starting a secret-bearing server: ${change}`,
      async () => {
        await ctx.store.updateProjectSettings('p1', {
          dopplerProject: 'demo',
          dopplerConfig: 'staging',
        });
        const resolveSecret = vi.fn(async () => {
          if (change === 'during-resolution')
            await ctx.store.updateProjectSettings('p1', { dopplerConfig: 'production' });
          return Buffer.from('synthetic-staging-value');
        });
        await withResolver(
          createManagedDevServerSecretResolver({
            placeholders: NO_DEV_SERVER_PLACEHOLDERS,
            destinations: createSecretDestinationPolicy(ctx.store),
            getProjectBindings: (projectId) => ctx.store.projectDopplerBindings.list(projectId),
            secretAccess: createLocalSecretAccess(resolveSecret),
          }),
        );
        const entry = await manager.add('s1', {
          name: 'api',
          command: 'node server.mjs',
          secretBindings,
        });
        await manager.approve('s1', 'api', {
          command: entry.command,
          workdir: '.',
          secretBindings,
          providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
        });
        await manager.start('s1', 'api', 'agent');
        expect(resolveSecret).toHaveBeenCalledWith({
          projectId: 'p1',
          connectionId: 'legacy-doppler',
          dopplerProject: 'demo',
          dopplerConfig: 'staging',
          secretName: 'ATTENDEE_API_KEY',
          person: { userId: null },
        });
        if (change === 'unchanged') {
          expect(sandbox.started).toHaveLength(1);
          expect(sandbox.started[0]!.secrets).toEqual([
            { env: 'API_KEY', value: 'synthetic-staging-value' },
          ]);
        } else {
          expect((await ctx.store.getProjectSettings('p1'))?.dopplerConfig).toBe('production');
          expect(sandbox.started).toHaveLength(0);
        }
      },
    );
  }

  // ADR 0038: an approval of protected secrets is stored only with the statement the
  // device signed for exactly the shown server, which then covers its starts.
  it('stores a device-signed approval only after it was checked against the shown server', async () => {
    const approval = { statement: { approvalId: 'first' }, signature: 'sig' } as never;
    const check = vi.fn(async (...args: unknown[]) => {
      if (args[4] === undefined) throw new ManagedDevServerError('Approve on your device.', 409);
    });
    const view = vi.fn(
      async (): Promise<{
        secretApproval: SecretApprovalCard;
        deviceApprovalExpiresAt: string | null;
      }> => ({
        secretApproval: { projectId: 'p1', secrets: [] },
        deviceApprovalExpiresAt: '2026-12-12T22:00:00.000Z',
      }),
    );
    await withResolver(
      vi.fn(async () => []),
      undefined,
      undefined,
      undefined,
      {
        deviceApproval: { check, view },
      },
    );
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    const seen = {
      command: entry.command,
      workdir: '.',
      secretBindings,
      providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
    };
    await expect(manager.approve('s1', 'api', seen)).rejects.toThrow('Approve on your device.');
    expect((await ctx.store.managedDevServers.get(entry.id))?.approved).toBe(false);
    await manager.approve('s1', 'api', seen, { deviceApproval: approval });
    expect(check).toHaveBeenLastCalledWith(
      'p1',
      entry.id,
      expect.objectContaining({ command: entry.command, workdir: '.', secretBindings }),
      [expect.objectContaining({ reference: 'ATTENDEE_API_KEY' })],
      approval,
    );
    expect(await ctx.store.managedDevServers.approvedDeviceApproval(entry.id)).toEqual(approval);
    expect((await manager.view('s1'))[0]).toMatchObject({
      deviceApprovalExpiresAt: '2026-12-12T22:00:00.000Z',
    });
    // Without a usable device approval the next start needs one: the app asks again.
    const protectedCard = {
      projectId: 'p1',
      secrets: [
        {
          alias: 'ATTENDEE_API_KEY',
          secretId: 'sec-1',
          version: 1,
          ownerProjectId: 'p1',
          valueSha256: 'b'.repeat(64),
          protection: 'device' as const,
        },
      ],
    };
    view.mockResolvedValueOnce({
      secretApproval: protectedCard,
      deviceApprovalExpiresAt: '2026-12-12T22:00:00.000Z',
    });
    expect((await manager.view('s1'))[0]?.approved).toBe(true);
    view.mockResolvedValueOnce({ secretApproval: protectedCard, deviceApprovalExpiresAt: null });
    expect((await manager.view('s1'))[0]?.approved).toBe(false);
  });

  it('keeps no device-signed approval that nothing checked', async () => {
    await withResolver(vi.fn(async () => []));
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    await manager.approve(
      's1',
      'api',
      {
        command: entry.command,
        workdir: '.',
        secretBindings,
        providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
      },
      { deviceApproval: { statement: { approvalId: 'unchecked' }, signature: 'sig' } as never },
    );
    expect(await ctx.store.managedDevServers.approvedDeviceApproval(entry.id)).toBeUndefined();
  });

  it('requires displayed binding approval for agent starts and resolves fresh values at restart', async () => {
    const resolveSecrets = vi.fn(async () => [
      { env: 'API_KEY', value: `synthetic-value-${resolveSecrets.mock.calls.length}` },
    ]);
    await withResolver(resolveSecrets);
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    await expect(manager.start('s1', 'api', 'agent')).rejects.toThrow('approve');
    expect(resolveSecrets).not.toHaveBeenCalled();
    await expect(
      manager.approve('s1', 'api', { command: entry.command, workdir: '.' }),
    ).rejects.toThrow('changed');
    await manager.approve('s1', 'api', {
      command: entry.command,
      workdir: '.',
      secretBindings,
      providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
    });
    await manager.start('s1', 'api', 'agent');
    expect(resolveSecrets).toHaveBeenCalledWith(
      'p1',
      secretBindings,
      (await manager.view('s1'))[0]!.providerSnapshot?.authority,
      null,
      sandbox.started[0]!.instanceId,
      // What a device-signed approval names (ADR 0038): the entry, not a request field.
      { serverId: entry.id, command: 'node server.mjs', workdir: '.' },
    );
    expect(sandbox.started[0]!.secrets).toEqual([{ env: 'API_KEY', value: 'synthetic-value-1' }]);
    expect(sandbox.started[0]!.env).not.toHaveProperty('API_KEY');
    await manager.restart('s1', 'api', 'agent');
    expect(sandbox.started[1]!.secrets).toEqual([{ env: 'API_KEY', value: 'synthetic-value-2' }]);
    const instance = (await ctx.store.managedDevServers.listInstances({ serverId: entry.id }))[0]!;
    expect(instance.lastRunSecretBindings).toEqual(secretBindings);
    expect(JSON.stringify(await manager.view('s1'))).not.toContain('synthetic-value');
  });

  for (const change of ['provider', 'legacy', 'lookup-error', 'recovery'] as const) {
    it(`requires fresh provider approval after ${change}`, async () => {
      await ctx.store.updateProjectSettings('p1', {
        dopplerProject: 'demo',
        dopplerConfig: 'staging',
      });
      const resolveSecrets = vi.fn(async () => [{ env: 'API_KEY', value: 'synthetic' }]);
      await withResolver(resolveSecrets);
      const entry = await manager.add('s1', {
        name: 'api',
        command: 'node server.mjs',
        secretBindings,
      });
      await manager.approve('s1', 'api', {
        command: entry.command,
        workdir: '.',
        secretBindings,
        providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
      });
      if (change === 'recovery') {
        await manager.start('s1', 'api', 'agent');
        sandbox.recreate();
        resolveSecrets.mockClear();
      }
      if (change === 'legacy')
        await ctx.db
          .updateTable('managed_dev_servers')
          .set({ approved_provider_authority: JSON.stringify(['demo', 'staging']) })
          .where('id', '=', entry.id)
          .execute();
      else if (change === 'lookup-error')
        vi.spyOn(projectBindings, 'list').mockRejectedValueOnce(new Error('lookup unavailable'));
      else await ctx.store.updateProjectSettings('p1', { dopplerConfig: 'production' });
      if (change === 'recovery') await manager.tick();
      else await manager.start('s1', 'api', 'agent');
      expect(resolveSecrets).not.toHaveBeenCalled();
      expect(sandbox.started).toHaveLength(change === 'recovery' ? 1 : 0);
      if (change !== 'lookup-error') expect((await manager.view('s1'))[0]!.approved).toBe(false);
      await manager.approve('s1', 'api', {
        command: entry.command,
        workdir: '.',
        secretBindings,
        providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
      });
      await manager.start('s1', 'api', 'agent');
      expect(resolveSecrets).toHaveBeenCalledOnce();
    });
  }

  it.each(['replacement', 'rotation', 'recreation'] as const)(
    'requires new approval after %s of a referenced connection',
    async (change) => {
      await ctx.store.updateProjectSettings('p1', { dopplerProject: 'demo', dopplerConfig: 'dev' });
      const resolveSecrets = vi.fn(async () => []);
      await withResolver(resolveSecrets);
      await ctx.db
        .insertInto('doppler_connections')
        .values([
          { id: 'billing', label: 'Billing', token: null },
          { id: 'other', label: 'Other', token: null },
        ])
        .execute();
      const target = { dopplerProject: 'billing', dopplerConfig: 'production' };
      const binding = await ctx.store.projectDopplerBindings.add('p1', {
        ...target,
        connectionId: 'billing',
      });
      const qualified = [
        ...secretBindings,
        { secretAlias: 'billing/production/API_KEY', env: 'BILLING_KEY' },
      ];
      const entry = await manager.add('s1', {
        name: 'api',
        command: 'node server.mjs',
        secretBindings: qualified,
      });
      const seen = {
        command: entry.command,
        workdir: '.',
        secretBindings: qualified,
        providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
      };
      await manager.approve('s1', 'api', seen);

      // Approval covers only the connections used by the requested secrets.
      await ctx.db
        .updateTable('doppler_connections')
        .set({ token_revision: '00000000-0000-4000-8000-000000000010' })
        .where('id', '=', 'other')
        .execute();
      expect((await manager.view('s1'))[0]!.approved).toBe(true);
      if (change !== 'rotation') {
        await ctx.store.projectDopplerBindings.remove('p1', binding.id);
        await ctx.store.projectDopplerBindings.add('p1', {
          ...target,
          connectionId: change === 'replacement' ? 'other' : 'billing',
        });
      } else {
        await ctx.db
          .updateTable('doppler_connections')
          .set({ token_revision: '00000000-0000-4000-8000-000000000011' })
          .where('id', '=', 'billing')
          .execute();
      }
      const refreshed = (await manager.view('s1'))[0]!;
      expect(refreshed.approved).toBe(false);
      expect(refreshed.providerSnapshot?.project).toBe(seen.providerSnapshot?.project);
      expect(refreshed.providerSnapshot?.config).toBe(seen.providerSnapshot?.config);
      expect(refreshed.providerSnapshot?.authority).not.toBe(seen.providerSnapshot?.authority);
      await expect(manager.approve('s1', 'api', seen)).rejects.toThrow('provider');
      await manager.start('s1', 'api', 'agent');
      expect(resolveSecrets).not.toHaveBeenCalled();
      expect(sandbox.started).toHaveLength(0);

      await manager.approve('s1', 'api', { ...seen, providerSnapshot: refreshed.providerSnapshot });
      await manager.start('s1', 'api', 'agent');
      expect(sandbox.started).toHaveLength(1);
    },
  );

  it('uses effective provider approval for the instance and its local switch', async () => {
    await withResolver(async () => [{ env: 'API_KEY', value: 'synthetic' }]);
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    await manager.approve('s1', 'api', {
      command: entry.command,
      workdir: '.',
      secretBindings,
      providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
    });
    await manager.start('s1', 'api', 'agent');
    const run = sandbox.started[0]!;
    sandbox.listen(run.instanceId, Number(run.env.PORT));
    await manager.tick();
    expect((await manager.view('s1'))[0]).toMatchObject({
      approved: true,
      instance: { state: 'running', awaitingApproval: false, localOn: true },
    });
    await ctx.store.updateProjectSettings('p1', { dopplerConfig: 'production' });
    expect((await manager.view('s1'))[0]).toMatchObject({
      approved: false,
      instance: { state: 'running', awaitingApproval: true, localOn: false },
    });
  });

  it.each(['drift', 'reapproved', 'legacy', 'retry stop'] as const)(
    'stops obsolete secret-bearing runs and removes local access after %s',
    async (change) => {
      await withResolver(
        async () => [{ env: 'API_KEY', value: 'synthetic' }],
        undefined,
        shares.local,
      );
      const entry = await manager.add('s1', {
        name: 'api',
        command: 'node server.mjs',
        secretBindings,
      });
      const approve = async () => {
        const view = (await manager.view('s1'))[0]!;
        await manager.approve('s1', 'api', {
          command: entry.command,
          workdir: '.',
          secretBindings,
          providerSnapshot: view.providerSnapshot,
        });
        return view.providerSnapshot?.authority;
      };
      const authority = await approve();
      await manager.start('s1', 'api', 'agent');
      const run = sandbox.started[0]!;
      sandbox.listen(run.instanceId, Number(run.env.PORT));
      await manager.tick();
      expect(shares.shares).toHaveLength(1);
      expect(
        (await ctx.store.managedDevServers.getInstance(run.instanceId))?.lastRunProviderAuthority,
      ).toBe(authority);

      if (change === 'legacy')
        await ctx.store.managedDevServers.updateInstance(run.instanceId, {
          lastRunProviderAuthority: null,
        });
      else await ctx.store.updateProjectSettings('p1', { dopplerConfig: 'production' });
      if (change === 'reapproved') expect(await approve()).not.toBe(authority);
      expect((await manager.view('s1'))[0]!.instance).toMatchObject({
        localOn: false,
        awaitingApproval: true,
        url: null,
        localShareId: null,
      });
      expect(sandbox.started).toHaveLength(1);
      if (change === 'retry stop') {
        sandbox.stop.mockRejectedValueOnce(new Error('Docker unavailable'));
        await manager.tick();
        expect((await instanceOf()).desired).toBe('running');
        expect(shares.shares).toHaveLength(0);
      }
      await manager.tick();
      expect(shares.shares).toHaveLength(0);
      expect(sandbox.stop).toHaveBeenCalledWith(expect.anything(), run.instanceId);
      expect((await instanceOf()).state).toBe('stopped');
      if (change === 'reapproved') {
        await manager.start('s1', 'api', 'agent');
        expect(sandbox.started).toHaveLength(2);
      }
    },
  );

  it('keeps the approved authority after a failed launch so the next start still applies', async () => {
    await withResolver(async () => [{ env: 'API_KEY', value: 'synthetic' }]);
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    await manager.approve('s1', 'api', {
      command: entry.command,
      workdir: '.',
      secretBindings,
      providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
    });
    vi.spyOn(sandbox.runtime, 'startManagedServer').mockResolvedValueOnce({
      ok: false,
      reason: 'port busy',
    });
    await manager.start('s1', 'api', 'agent');
    const failed = (await ctx.store.managedDevServers.listInstances({ serverId: entry.id }))[0]!;
    expect(failed.state).toBe('crashed');
    // A null authority read as "Doppler access changed": the public link was revoked
    // and the person was asked to approve a server whose access never changed.
    expect(await managedRunProviderCurrent(ctx.store, failed)).toBe(true);
    await manager.start('s1', 'api', 'agent');
    expect(sandbox.started).toHaveLength(1);
  });

  it('never launches a partial secret set or stores resolver diagnostics', async () => {
    await withResolver(async () => {
      throw new Error('synthetic-private-value');
    });
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    await manager.approve('s1', 'api', {
      command: entry.command,
      workdir: '.',
      secretBindings,
      providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
    });
    await manager.start('s1', 'api', 'agent');
    expect(sandbox.started).toHaveLength(0);
    expect((await instanceOf()).state).toBe('crashed');
    expect(JSON.stringify(await manager.view('s1'))).not.toContain('synthetic-private-value');
  });

  it('recovers with the last approved mapping rather than an unapproved edit', async () => {
    const resolveSecrets = vi.fn(async () => [{ env: 'API_KEY', value: 'synthetic-value' }]);
    await withResolver(resolveSecrets);
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    await manager.approve('s1', 'api', {
      command: entry.command,
      workdir: '.',
      secretBindings,
      providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
    });
    await manager.start('s1', 'api', 'agent');
    const run = sandbox.started[0]!;
    sandbox.listen(run.instanceId, Number(run.env.PORT));
    await manager.tick();
    await manager.update('s1', 'api', {
      secretBindings: [{ secretAlias: 'EXPO_TOKEN', env: 'OTHER_KEY' }],
    });
    expect((await instanceOf()).restartToApply).toBe(true);
    sandbox.recreate();
    now += 6000;
    await manager.tick();
    const authority = await ctx.store.managedDevServers.approvedProviderAuthority(entry.id);
    // Recovery runs what last ran, and a signed approval must name that, not the edit.
    const ran = { serverId: entry.id, command: 'node server.mjs', workdir: '.' };
    expect(resolveSecrets.mock.calls).toEqual([
      ['p1', secretBindings, authority, null, run.instanceId, ran],
      ['p1', secretBindings, authority, null, run.instanceId, ran],
    ]);
    expect(sandbox.started[1]!.secrets).toEqual([{ env: 'API_KEY', value: 'synthetic-value' }]);
    await expect(manager.restart('s1', 'api', 'agent')).rejects.toThrow('approve');
  });

  // ADR 0023 §3: a server's secrets resolve through the connection of the person it
  // was started for. Recovery must keep that person, never whoever is around later.
  it('resolves with the starting person and keeps them on recovery', async () => {
    const resolveSecrets = vi.fn<(...args: unknown[]) => Promise<{ env: string; value: string }[]>>(
      async () => [{ env: 'API_KEY', value: 'synthetic-value' }],
    );
    let runningFor: string | null | undefined = 'lena';
    await withResolver(resolveSecrets, async () => runningFor);
    const entry = await manager.add('s1', {
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    await manager.approve(
      's1',
      'api',
      {
        command: entry.command,
        workdir: '.',
        secretBindings,
        providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
      },
      { approvedBy: 'lena' },
    );
    await manager.start('s1', 'api', 'agent');
    const run = sandbox.started[0]!;
    sandbox.listen(run.instanceId, Number(run.env.PORT));
    await manager.tick();
    runningFor = 'mia';
    sandbox.recreate();
    now += 6000;
    await manager.tick();
    expect(resolveSecrets.mock.calls.map((call) => call[3])).toEqual(['lena', 'lena']);
    expect(
      (await ctx.store.managedDevServers.listInstances({ serverId: entry.id }))[0]!.lastRunUserId,
    ).toBe('lena');

    // Lena's approval does not let the administrator run it with his secrets,
    // and refusing must not stop the server Lena runs.
    const stopsBefore = (sandbox.runtime.stopManagedServer as unknown as { mock?: unknown })
      ? vi.spyOn(sandbox.runtime, 'stopManagedServer')
      : undefined;
    await expect(manager.restart('s1', 'api', 'operator', 'admin')).rejects.toThrow(
      'approve this server yourself',
    );
    expect(stopsBefore).not.toHaveBeenCalled();
    stopsBefore?.mockRestore();
    await manager.approve(
      's1',
      'api',
      {
        command: entry.command,
        workdir: '.',
        secretBindings,
        providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
      },
      { approvedBy: 'admin' },
    );
    await manager.restart('s1', 'api', 'operator', 'admin');
    expect(resolveSecrets.mock.calls.at(-1)?.[3]).toBe('admin');

    runningFor = undefined;
    await expect(manager.restart('s1', 'api', 'agent')).rejects.toThrow('no running turn');

    // An approval nobody is recorded for is no one's: it no longer counts as the
    // installation's administrator's, which would start it with their secrets
    // unreviewed. Earlier approvals got their approver by migration instead.
    await manager.approve('s1', 'api', {
      command: entry.command,
      workdir: '.',
      secretBindings,
      providerSnapshot: (await manager.view('s1'))[0]!.providerSnapshot,
    });
    const administrator = '00000000-0000-4000-8000-000000000001';
    await expect(manager.restart('s1', 'api', 'operator', administrator)).rejects.toThrow(
      'approve this server yourself',
    );
  });
});

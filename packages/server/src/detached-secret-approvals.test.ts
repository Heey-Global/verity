import { expect, it, vi } from 'vitest';
import type { Conductor } from '@verity/session';
import type { EventStore, ProjectRecord, SafeSecretRow, SessionRecord } from '@verity/store';

import { createAutomationExecutor } from './automation-executor.js';
import { createMcpGateway } from './mcp-gateway.js';
import { configureDetachedSecretApprovals } from './detached-secret-approvals.js';
import { referencedSnapshot } from './brokered-http-tool.js';
import type { ProjectDopplerBinding } from './doppler-secret-reference.js';
import type {
  BrokeredToolApprovalRecord,
  BrokeredToolApprovalStore,
} from './brokered-tool-approval-store.js';

const record: BrokeredToolApprovalRecord = {
  id: 'receipt',
  projectId: 'project',
  sessionId: 'session',
  invocationId: 'original',
  toolName: 'verity_http_request',
  canonicalInput: '{"url":"https://api.example.com"}',
  requestMac: 'mac',
  macKeyId: 'key',
  authorizationSnapshot:
    '{"bindings":[{"bindingId":"b","connectionId":"c","dopplerProject":"p","dopplerConfig":"staging"}]}',
  status: 'pending',
  scope: null,
  decidedBy: null,
  createdAt: '2026-11-20T00:00:00Z',
  decidedAt: null,
};

const obsolete: BrokeredToolApprovalRecord = {
  ...record,
  id: 'obsolete',
  authorizationSnapshot:
    '{"bindings":[{"connectionId":"c","dopplerProject":"p","dopplerConfig":"staging"}]}',
};
const malformed = { ...record, id: 'malformed', authorizationSnapshot: '{' };

const staging: ProjectDopplerBinding = {
  id: 'b',
  connectionId: 'c',
  dopplerProject: 'p',
  dopplerConfig: 'staging',
  isDefault: true,
};
const secretRun = (id: string, bindings: ProjectDopplerBinding[]) => ({
  ...record,
  id,
  toolName: 'verity_secret_run' as const,
  canonicalInput: JSON.stringify({
    secrets: [{ secretAlias: 'SERVICE_REGION', env: 'SERVICE_REGION' }],
    command: ['/usr/bin/env'],
  }),
  // The secret has no destinations, so the gateway binds it as plaintext (ADR 0036).
  authorizationSnapshot: JSON.stringify(
    referencedSnapshot(bindings, ['SERVICE_REGION'], ['SERVICE_REGION']),
  ),
});

function harness({
  pending = [record],
  approved = [],
  decisions = [],
  bindings = async () => [],
  presentation,
}: {
  presentation?: (
    projectId: string,
    toolName: string,
    request: unknown,
  ) => Promise<Record<string, unknown>>;
  pending?: BrokeredToolApprovalRecord[];
  approved?: BrokeredToolApprovalRecord[];
  decisions?: BrokeredToolApprovalRecord[];
  bindings?: () => Promise<ProjectDopplerBinding[]>;
} = {}) {
  let provider!: Parameters<Conductor['configureDetachedPermissions']>[0];
  const decide = vi.fn(async () => ({ ...record, status: 'approved' as const }));
  const canExecute = vi.fn(async () => true);
  const snapshot = vi.fn(async () => record.authorizationSnapshot);
  const getSecret = vi.fn<EventStore['safeSecrets']['getAvailable']>(async () => undefined);
  const hasProjectPermission = vi.fn(async () => true);
  const validated: (boolean | undefined)[] = [];
  const resume = vi.fn<Conductor['resumeDetachedPermission']>(
    async (_id, _request, _actor, validate) => {
      validated.push(await validate?.());
    },
  );
  const getSession = vi.fn(async () => ({ projectId: 'project' }));
  const retirePending = vi.fn(async () => true);
  configureDetachedSecretApprovals({
    conductor: {
      configureDetachedPermissions: (next) => {
        provider = next;
      },
      resumeDetachedPermission: resume,
    },
    store: {
      getSession,
      projectDopplerBindings: { list: bindings },
      safeSecrets: { listAvailable: async () => [], getAvailable: getSecret },
      secretDestinations: { ofBuiltin: async () => new Map(), ofDoppler: async () => new Map() },
      hasProjectPermission,
    } as unknown as Parameters<typeof configureDetachedSecretApprovals>[0]['store'],
    approvals: {
      listApproved: async () => approved,
      listUnrecordedDecisions: async () => decisions,
      get: async (id: string) => pending.find((entry) => entry.id === id),
      listPending: async () => pending,
      retirePending,
      decide,
    } as unknown as BrokeredToolApprovalStore,
    gateway: { authorizationSnapshot: snapshot },
    canExecute,
    ...(presentation === undefined ? {} : { presentation }),
  });
  return {
    provider,
    decide,
    canExecute,
    snapshot,
    getSession,
    resume,
    validated,
    retirePending,
    getSecret,
  };
}

it('restores the exact secret card without restoring a caller or executing a tool', async () => {
  const { provider, decide } = harness();
  expect(await provider.list('session')).toMatchObject([
    {
      toolUseId: 'receipt',
      toolName: 'verity_http_request',
      input: { url: 'https://api.example.com' },
    },
  ]);
  expect(decide).not.toHaveBeenCalled();
});

it('binds a restored decision to the answering user and retains the selected scope', async () => {
  const { provider, decide, canExecute } = harness();
  expect(
    await provider.decide('session', 'receipt', { behavior: 'allow' }, 'user', 'project'),
  ).toBe(true);
  expect(canExecute).toHaveBeenCalledWith('user', 'project');
  expect(decide).toHaveBeenCalledWith('receipt', 'session', true, 'user', 'project');
});

it('allows a personal secret receipt only for the owner, including after a restart', async () => {
  const builtin = {
    storage: 'builtin',
    bindingId: 'safe-secret:safe1',
    secretId: 'safe1',
    name: 'SERVICE_REGION',
    version: 1,
  };
  const receipt = {
    ...record,
    authorizationSnapshot: JSON.stringify({ bindings: [builtin] }),
  };
  const { provider, decide, snapshot, getSecret, validated } = harness({
    pending: [receipt],
    approved: [{ ...receipt, status: 'approved', decidedBy: 'owner', scope: 'once' }],
  });
  snapshot.mockResolvedValue(receipt.authorizationSnapshot);
  const allow = { behavior: 'allow' } as const;
  const row: SafeSecretRow = {
    id: builtin.secretId,
    projectId: receipt.projectId,
    name: builtin.name,
    version: builtin.version,
    owner: { kind: 'person', personId: 'owner' },
    usage: 'owner',
    createdBy: 'owner',
    updatedBy: 'owner',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    keyId: 'key',
    nonce: 'nonce',
    ciphertext: 'sealed',
  };
  getSecret.mockResolvedValue(row);
  expect(await provider.decide('session', 'receipt', allow, 'other', 'project')).toBe(false);
  expect(decide).not.toHaveBeenCalled();
  expect(await provider.decide('session', 'receipt', allow, 'owner', 'project')).toBe(true);
  await provider.resumeApproved?.('session');
  expect(validated).toEqual([true]);
  getSecret.mockResolvedValue({ ...row, version: 2 });
  await provider.resumeApproved?.('session');
  expect(validated).toEqual([true]);
});

it.each(['provider', 'rights', 'project'] as const)(
  'rejects a restored allow after %s changes',
  async (changed) => {
    const { provider, decide, snapshot, canExecute, getSession } = harness();
    if (changed === 'provider') snapshot.mockResolvedValue('replacement');
    if (changed === 'rights') canExecute.mockResolvedValue(false);
    if (changed === 'project') getSession.mockResolvedValue({ projectId: 'other' });
    expect(await provider.decide('session', 'receipt', { behavior: 'allow' }, 'user', 'once')).toBe(
      false,
    );
    expect(decide).not.toHaveBeenCalled();
  },
);

it('recovers fresh requests and their decisions alongside obsolete and malformed snapshots', async () => {
  const once = { status: 'approved', scope: 'once', decidedBy: 'user' } as const;
  const { provider, decide, resume, validated } = harness({
    pending: [obsolete, malformed, record],
    approved: [
      { ...obsolete, ...once },
      { ...malformed, ...once },
      { ...record, ...once },
    ],
    decisions: [
      { ...obsolete, status: 'denied' },
      { ...record, ...once },
    ],
  });
  expect((await provider.list('session')).map((entry) => entry.toolUseId)).toEqual(['receipt']);
  expect(await provider.decide('session', 'obsolete', { behavior: 'allow' }, 'user', 'once')).toBe(
    false,
  );
  expect(decide).not.toHaveBeenCalled();
  await provider.resumeApproved?.('session');
  expect(resume).toHaveBeenCalledOnce();
  expect(resume).toHaveBeenCalledWith(
    'session',
    expect.objectContaining({ toolUseId: 'receipt' }),
    'user',
    expect.any(Function),
  );
  expect(validated).toEqual([true]);
  const notices = await provider.listUnrecordedDecisions?.('session');
  expect(notices?.map((event) => event.secretApproval)).toEqual([
    {
      id: 'obsolete',
      tool: record.toolName,
      input: { url: 'https://api.example.com' },
      decision: 'denied',
    },
    expect.objectContaining({
      id: 'receipt',
      decision: 'once',
      secretSource: { project: 'p', config: 'staging' },
    }),
  ]);
});

// Without retirement a receipt that can never be approved stays pending forever:
// no card is shown for it, it cannot be decided, and reopening refuses a pending
// receipt, so the request is stuck until the agent happens to send it again.
it('retires pending receipts whose bindings changed, but keeps those it cannot judge', async () => {
  const moved = secretRun('moved', [staging]);
  const transient = secretRun('transient', [staging]);
  const production = { ...staging, id: 'b2', dopplerConfig: 'production' };
  const bindings = vi.fn(async (): Promise<ProjectDopplerBinding[]> => [staging]);
  const { provider, snapshot, retirePending } = harness({
    pending: [obsolete, malformed, moved, transient],
    bindings,
  });
  // The gateway sees neither as current: one moved to another config, the other
  // hit a temporary failure while its stored binding is unchanged.
  snapshot.mockRejectedValue(new Error('temporarily unavailable'));
  // Legacy and malformed snapshots are stale without a lookup; `moved` reads first.
  bindings.mockResolvedValueOnce([production]);

  expect(await provider.list('session')).toEqual([]);
  expect(retirePending.mock.calls).toEqual([
    ['obsolete', 'session'],
    ['malformed', 'session'],
    ['moved', 'session'],
  ]);

  retirePending.mockClear();
  bindings.mockRejectedValue(new Error('database unavailable'));
  await provider.list('session');
  expect(retirePending.mock.calls).toEqual([
    ['obsolete', 'session'],
    ['malformed', 'session'],
  ]);
});

// The app warns about plaintext from `secretDelivery` alone, so a saved plaintext card
// is shown with it or not at all (ADR 0036).
it('uses verified stored delivery when plaintext card presentation fails', async () => {
  const run = secretRun('run', [staging]);
  const delivery = [
    { reference: 'SERVICE_REGION', delivery: 'plaintext', reason: 'no_destinations' },
  ];
  let present = async (): Promise<Record<string, unknown>> => ({ secretDelivery: delivery });
  const { provider, snapshot, retirePending } = harness({
    pending: [run],
    bindings: async () => [staging],
    presentation: () => present(),
  });
  snapshot.mockResolvedValue(run.authorizationSnapshot);

  expect(await provider.list('session')).toMatchObject([
    { toolUseId: 'run', input: { secretDelivery: delivery } },
  ]);
  present = async () => {
    throw new Error('destinations unavailable');
  };
  expect(await provider.list('session')).toMatchObject([
    { toolUseId: 'run', input: { secretDelivery: delivery } },
  ]);
  expect(retirePending).not.toHaveBeenCalled();
});

it('retires a stale receipt during warning recovery and retains an unreadable one', async () => {
  const run = secretRun('run', [staging]);
  const bindings = vi.fn(async () => [{ ...staging, dopplerConfig: 'production' }]);
  const { provider, snapshot, retirePending } = harness({ pending: [run], bindings });
  snapshot.mockResolvedValue(run.authorizationSnapshot);

  expect(await provider.list('session')).toEqual([]);
  expect(retirePending).toHaveBeenCalledExactlyOnceWith(run.id, 'session');

  retirePending.mockClear();
  bindings.mockRejectedValue(new Error('binding store unavailable'));
  expect(await provider.list('session')).toEqual([]);
  expect(retirePending).not.toHaveBeenCalled();
});

it('surfaces and reloads a scheduled command approval without the presentation adapter', async () => {
  const run = secretRun('run', [staging]);
  const { provider, snapshot, canExecute, decide, retirePending } = harness({
    pending: [run],
    bindings: async () => [staging],
  });
  snapshot.mockResolvedValue(run.authorizationSnapshot);

  const session: SessionRecord = {
    sessionId: 'session',
    projectId: 'project',
    worktree: '/work/session',
    model: 'model',
    name: null,
    lastSeenEventCount: null,
  };
  const expectedCard = {
    toolUseId: run.id,
    input: {
      secretDelivery: [
        { reference: 'SERVICE_REGION', delivery: 'plaintext', reason: 'no_destinations' },
      ],
    },
  };
  const surfaced = vi.fn(async (sessionId: string) => provider.list(sessionId));
  const invokeTool = vi.fn();
  const gateway = createMcpGateway({
    resolveCaller: async () => ({ sessionId: session.sessionId, turnId: 'scheduled' }),
    authorizationSnapshot: snapshot,
    detachedApprovals: {
      createOrFindPending: async () => run,
    } as unknown as BrokeredToolApprovalStore,
    surfaceDetachedApproval: async (sessionId) => {
      await surfaced(sessionId);
    },
    invokeTool,
    requestApproval: vi.fn(),
    recordCall: async () => {},
    requestMac: async () => ({ requestMac: run.requestMac, macKeyId: run.macKeyId }),
  });
  const automation = createAutomationExecutor({
    getSession: async () => session,
    getProject: async () => ({ id: 'project', state: 'active' }) as ProjectRecord,
    appendNotice: async () => {},
    dispatchTurnWhenIdle: async (_sessionId, _prompt, options) => {
      expect(options.initiatedBy).toEqual({ userId: 'sponsor' });
      for (const id of [1, 2]) {
        const response = await gateway.handle({
          projectId: 'project',
          token: 'session-token',
          body: {
            jsonrpc: '2.0',
            id,
            method: 'tools/call',
            params: { name: run.toolName, arguments: JSON.parse(run.canonicalInput) },
          },
        });
        expect(response.body).toMatchObject({
          result: {
            content: [{ text: expect.stringContaining(run.id) }],
          },
        });
      }
      return { accepted: true };
    },
  });
  await expect(
    automation.run({
      id: 'scheduled-check',
      sessionId: session.sessionId,
      sponsorUserId: 'sponsor',
      name: 'Scheduled check',
      prompt: 'Check the environment.',
      script: null,
      model: null,
    }),
  ).resolves.toMatchObject({ outcome: 'acted' });
  expect(surfaced).toHaveBeenCalledTimes(2);
  for (const result of surfaced.mock.results)
    expect(await result.value).toMatchObject([expectedCard]);
  expect(await provider.list(session.sessionId)).toMatchObject([expectedCard]);
  expect(invokeTool).not.toHaveBeenCalled();
  canExecute.mockResolvedValue(false);
  expect(await provider.decide('session', run.id, { behavior: 'allow' }, 'other', 'once')).toBe(
    false,
  );
  expect(decide).not.toHaveBeenCalled();
  expect(retirePending).not.toHaveBeenCalled();
});

// Bound before plaintext approvals, it names no plaintext, yet its secret has no
// destinations: it can never run, so it must not linger without a card (ADR 0036).
it('retires a receipt from before plaintext approvals for a secret without destinations', async () => {
  const earlier = {
    ...secretRun('earlier', [staging]),
    authorizationSnapshot: JSON.stringify(referencedSnapshot([staging], ['SERVICE_REGION'])),
  };
  const kept = secretRun('kept', [staging]);
  const { provider, snapshot, retirePending } = harness({
    pending: [earlier, kept],
    bindings: async () => [staging],
  });
  snapshot.mockRejectedValue(new Error('temporarily unavailable'));

  await provider.list('session');
  expect(retirePending.mock.calls).toEqual([['earlier', 'session']]);
});

it.each([
  { auth: true, caller: 'alice', approver: 'alice', allowed: true },
  { auth: true, caller: 'bob', approver: 'alice', allowed: false },
  { auth: true, caller: undefined, approver: 'alice', allowed: false },
  { auth: true, caller: 'alice', approver: null, allowed: false },
  { auth: false, caller: undefined, approver: '__local__', allowed: true },
  { auth: true, caller: 'alice', approver: '__local__', allowed: false },
])(
  'redeems consent only for its answering actor ($caller / $approver / auth=$auth)',
  async ({ auth, caller, approver, allowed }) => {
    const { installDetachedSecretApprovals } = await import('./detached-secret-approvals.js');
    const { legacyAdministratorId } = await import('./view-state-routes.js');
    const upstream = vi.fn(async () => {});
    const deps = {
      eventStore: { runningTurnInitiator: async () => (caller ? { userId: caller } : undefined) },
      mcpGateway: { authorizeDetachedApproval: upstream },
      authRegistry: { isEnabled: () => auth },
    } as unknown as Parameters<typeof installDetachedSecretApprovals>[1];
    const gateway = installDetachedSecretApprovals(
      {} as Parameters<typeof installDetachedSecretApprovals>[0],
      deps,
      {} as Conductor,
      async () => true,
    );
    const check = gateway.authorizeDetachedApproval({
      projectId: 'p',
      sessionId: 's',
      turnId: 't',
      decidedBy: approver,
    });
    if (allowed) {
      await expect(check).resolves.toBeUndefined();
      expect(upstream).toHaveBeenCalledOnce();
      if (!auth) {
        await expect(
          gateway.authorizeDetachedApproval({
            projectId: 'p',
            sessionId: 's',
            turnId: 't',
            decidedBy: legacyAdministratorId,
          }),
        ).resolves.toBeUndefined();
      }
    } else {
      await expect(check).rejects.toThrow('different user');
      expect(upstream).not.toHaveBeenCalled();
    }
  },
);

// One gateway serves live and saved cards alike (server-mcp-routes spreads these hooks
// into it); without the hook every signed use would reach the Safe unsigned (ADR 0038).
it('gives the gateway the held device approvals of live and saved cards', async () => {
  const { installDetachedSecretApprovals } = await import('./detached-secret-approvals.js');
  const { createSignedApprovalHold } = await import('./signed-secret-approvals.js');
  const hold = createSignedApprovalHold(() => Date.parse('2026-12-12T10:01:00Z'));
  const approval = { statement: { expiresAt: '2026-12-12T10:05:00Z' } } as never;
  hold.hold('s', 'tool-1', approval);
  const gateway = installDetachedSecretApprovals(
    {} as Parameters<typeof installDetachedSecretApprovals>[0],
    {
      eventStore: {},
      mcpGateway: {},
      signedApprovalHold: hold,
    } as unknown as Parameters<typeof installDetachedSecretApprovals>[1],
    {} as Conductor,
    async () => true,
  );
  expect(gateway.takeDeviceApproval?.('s', 'tool-1')).toBe(approval);
});

// A saved plaintext card offers the same answers as a live one: once or this session.
it('allows saved plaintext for the session but never as a project grant', async () => {
  const run = secretRun('plaintext-run', [staging]);
  const { provider, decide, snapshot } = harness({
    pending: [run],
    bindings: async () => [staging],
  });
  snapshot.mockResolvedValue(run.authorizationSnapshot);
  expect(await provider.decide('session', run.id, { behavior: 'allow' }, 'user', 'project')).toBe(
    false,
  );
  expect(decide).not.toHaveBeenCalled();
  expect(await provider.decide('session', run.id, { behavior: 'allow' }, 'user', 'session')).toBe(
    true,
  );
  expect(decide).toHaveBeenCalledWith(run.id, 'session', true, 'user', 'session');
});

import type { EventStore } from '@verity/store';
import { describe, expect, it } from 'vitest';
import type { ManagedDevServerManager } from './managed-dev-server-manager.js';
import type { ProjectActivityObservation } from './project-idle-sleep.js';
import {
  activityToken,
  lifecycleFor,
  observedLifecycle,
  type UpdateLifecycle,
} from './sandbox-lifecycle.js';
import { AVAILABLE_SANDBOX_UPDATE } from './server-fixture.test-helper.js';
import { consentTo, describeUpdateActivity, withinConsent } from './sandbox-update-activity.js';

const turn = {
  reason: 'turn',
  source: 'sessions',
  sessionId: 's',
  turnIdentity: 't',
} as const satisfies ProjectActivityObservation;
const server = { reason: 'dev_server', source: 'dev_server' } as const;
const late = { reason: 'unknown', source: 'dev_server_unverified' } as const;
const unknown = { reason: 'unknown', source: 'sessions' } as const;
const see = (...observations: ProjectActivityObservation[]) => ({ observations });

describe('what a person agreed to interrupt', () => {
  // The observed failure: the same running server read as "dev server" on one
  // look and as "unknown" on the next, so every confirmation was already stale.
  it('survives a late liveness check of the same servers', () => {
    const token = activityToken(see(server), ['web', 'api']);
    expect(activityToken(see(late), ['web', 'api'])).toBe(token);
    expect(activityToken(see(late, server), ['api', 'web'])).toBe(token);
    expect(activityToken(see(server), ['web'])).not.toBe(token);
    expect(activityToken(see(server, turn), ['web', 'api'])).not.toBe(token);
  });

  it('covers less than agreed, never more', () => {
    const consent = consentTo(see(server), ['web', 'api']);
    expect(withinConsent(see(server), ['web'], consent)).toBe(true);
    expect(withinConsent(see(), [], consent)).toBe(true);
    expect(withinConsent(see(server), ['web', 'other'], consent)).toBe(false);
    expect(withinConsent(see(turn), [], consent)).toBe(false);
    expect(withinConsent(see(server), [], consent)).toBe(false);
    expect(
      withinConsent(
        see({ reason: 'preview', source: 'public_preview', shareId: 'x' }),
        [],
        consent,
      ),
    ).toBe(false);
  });
});

it('names sessions and servers with their previews and never shows an identifier', async () => {
  const id = '21fd310e-87a1-4829-ae50-a988840b39da';
  const instances = [
    {
      id: 'i1',
      serverId: 'web',
      sessionId: 's',
      localAccess: true,
      lastRunSecretBindings: [],
    },
    // The same server in a second session is still one line on the page.
    {
      id: 'i3',
      serverId: 'web',
      sessionId: 'other',
      localAccess: false,
      lastRunSecretBindings: [],
    },
    { id: 'i2', serverId: 'api', sessionId: 's', localAccess: false, lastRunSecretBindings: [{}] },
  ];
  const activity = await describeUpdateActivity({
    projectId: 'p',
    snapshot: see(turn, server, { reason: 'preview', source: 'local_preview' }),
    sessions: [{ sessionId: 's', name: id }],
    store: {
      managedDevServers: {
        listInstances: async () => instances,
        get: async (serverId: string) => ({ name: serverId === 'web' ? 'Website' : 'API' }),
      },
      listPublicPreviewShares: async () => [{ managedInstanceId: 'i1', state: 'active' }],
    } as unknown as EventStore,
    devServers: {
      view: async () => [
        { id: 'web', approved: false },
        { id: 'api', approved: false },
      ],
    } as unknown as ManagedDevServerManager,
  });
  expect(activity).toEqual([
    { kind: 'session', name: 'another session' },
    { kind: 'dev_server', name: 'Website', previews: ['local', 'public'] },
    { kind: 'dev_server', name: 'API', needsApproval: true },
    { kind: 'preview', name: 'Local preview' },
  ]);
});

describe('the lifecycle a person sees', () => {
  const status = {
    ...AVAILABLE_SANDBOX_UPDATE,
    turnBlocked: true,
    selfRepair: 'stalled' as const,
  };
  const HOUR = 3_600_000;

  it('names running servers during a nightly schedule instead of offering a plain update', () => {
    const flow = lifecycleFor(
      {},
      'p',
      { ...status, blockedBy: ['dev_server'], scheduledTonight: true },
      undefined,
      { since: 0, reportedAt: 0, reasons: ['dev_server'] },
      5 * HOUR,
    );
    expect(flow).toMatchObject({
      phase: 'waiting',
      schedule: 'tonight',
      primaryAction: 'stop',
      // The window restarts them by itself: nobody has to act.
      attention: { required: false },
    });
  });

  it('checks unverified activity, then offers one retry', () => {
    const at = (now: number) =>
      lifecycleFor(
        {},
        'p',
        { ...status, blockedBy: ['unknown'] },
        undefined,
        { since: 0, unknownSince: 0, reportedAt: 0, reasons: ['unknown'] },
        now,
      );
    expect(at(1_000)).toMatchObject({ phase: 'waiting', check: { state: 'checking' } });
    expect(at(1_000).primaryAction).toBeUndefined();
    expect(at(600_000)).toMatchObject({
      check: { state: 'timed_out' },
      primaryAction: 'retry',
      attention: { required: false },
    });
    expect(at(HOUR).attention.required).toBe(true);
  });

  // One late probe after a long turn is not ten minutes of checking.
  it('counts the check from when it became the only reason', () => {
    const flow = lifecycleFor(
      {},
      'p',
      { ...status, blockedBy: ['unknown'] },
      undefined,
      { since: 0, unknownSince: 5 * HOUR, reportedAt: 0, reasons: ['unknown'] },
      5 * HOUR + 1_000,
    );
    expect(flow).toMatchObject({ check: { state: 'checking' }, attention: { required: false } });
  });

  const pending = {
    state: 'checking' as const,
    attemptId: 'asked',
    since: 0,
    attempts: 2,
    forceRebuild: false,
    confirmWarnings: true,
    interruptServices: true,
    consent: { services: [], previews: [] },
  };

  it('shows a waiting request, and the running update over it', () => {
    const show = (live?: { phase: 'building'; since: number; ahead: null }) =>
      lifecycleFor({}, 'p', AVAILABLE_SANDBOX_UPDATE, live, undefined, 5, pending);
    expect(show()).toMatchObject({
      phase: 'waiting',
      attemptId: 'asked',
      check: { state: 'checking', attempt: 3 },
    });
    expect(show({ phase: 'building', since: 1, ahead: null }).phase).toBe('building');
  });

  it('reports a failed request with its cause, before the reconciler retries', () => {
    const flow = lifecycleFor({}, 'p', AVAILABLE_SANDBOX_UPDATE, undefined, undefined, 5, {
      ...pending,
      state: 'failed',
      error: 'sandbox image build failed',
    });
    expect(flow).toMatchObject({ phase: 'failed', reasonCode: 'build', primaryAction: 'retry' });
    const named = lifecycleFor({}, 'p', AVAILABLE_SANDBOX_UPDATE, undefined, undefined, 5, {
      ...pending,
      state: 'failed',
      error: 'Recreating the sandbox of “build-tools” failed: no such container',
    });
    expect(named.reasonCode).toBe('internal');
  });

  const flow = (overrides: Partial<UpdateLifecycle>): UpdateLifecycle => ({
    phase: 'scheduled',
    schedule: 'idle',
    revision: 1,
    attemptId: 'a',
    phaseSince: 0,
    targetVersion: null,
    blockers: [],
    attention: { required: false },
    primaryAction: 'update',
    ...overrides,
  });

  it('puts what runs now before what the last pass saw', () => {
    expect(
      observedLifecycle(flow({}), see(server), ['web'], [{ kind: 'dev_server', name: 'web' }]),
    ).toMatchObject({
      phase: 'waiting',
      schedule: 'tonight',
      primaryAction: 'stop',
      names: ['web'],
    });
    const busy = observedLifecycle(flow({}), see(turn, server), ['web'], []);
    expect(busy).toMatchObject({ phase: 'waiting', primaryAction: 'stop' });
    expect(busy.schedule).toBeUndefined();
    // The nightly pass refuses while anything is unverified.
    expect(observedLifecycle(flow({}), see(server, late), ['web'], []).schedule).toBeUndefined();
    const ended = observedLifecycle(
      flow({ phase: 'waiting', blockers: ['turn'], primaryAction: 'stop' }),
      see(),
      [],
      [],
    );
    expect(ended).toMatchObject({ phase: 'scheduled', schedule: 'idle', primaryAction: 'update' });
  });

  it('keeps names from people without administrator rights', () => {
    const seen = observedLifecycle(flow({}), see(turn), [], undefined);
    expect(seen.names).toEqual(['other project activity']);
    expect(seen.activity).toBeUndefined();
  });

  it('keeps a person’s own request waiting whatever is observed meanwhile', () => {
    const waiting = flow({
      phase: 'waiting',
      check: { state: 'checking', since: 0, attempt: 1 },
      blockers: ['unknown'],
    });
    expect(observedLifecycle(waiting, see(unknown), [], []).check?.state).toBe('checking');
    expect(observedLifecycle(waiting, see(), [], []).phase).toBe('waiting');
  });
});

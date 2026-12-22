import { PermissionDecisionInProgressError } from '@verity/session';
import Fastify, { type FastifyInstance } from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

import { brokeredDopplerSnapshot } from './brokered-doppler-binding.js';
import { createDockerSessionGrants } from './docker-session-grants.js';
import { BUILTIN_SOURCE_PREFIX } from './doppler-secret-reference.js';
import {
  registerSessionControlRoutes,
  type SessionControlRouteDeps,
} from './session-control-routes.js';

type SignedCheck = NonNullable<SessionControlRouteDeps['signedApprovals']>['check'];

const database = {
  bindingId: `${BUILTIN_SOURCE_PREFIX}s1`,
  storage: 'builtin' as const,
  secretId: 's1',
  name: 'DB',
  version: 1,
};

describe('Session control routes', () => {
  let app: FastifyInstance;
  let deps: SessionControlRouteDeps;

  beforeEach(() => {
    app = Fastify();
    app.setErrorHandler((error, _request, reply) =>
      error instanceof ZodError
        ? reply.code(400).send({ error: 'invalid request' })
        : reply.send(error),
    );
    deps = {
      store: { getSession: vi.fn(async () => ({ sessionId: 's1' }) as never) },
      conductor: {
        stopSession: vi.fn(async () => ({ cancelled: false, droppedQueued: [] })),
        releaseUnconfirmedTermination: vi.fn(async () => false),
        decidePermission: vi.fn(async () => true),
        dequeue: vi.fn(async () => undefined),
        secretApprovalSnapshot: vi.fn(() => undefined),
      },
      cancelMeetingJobs: vi.fn(() => false),
      permissionResolved: vi.fn(),
    };
    registerSessionControlRoutes(app, deps);
  });

  it('rejects a non-boolean force flag before touching the session', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/sessions/s1/cancel',
      payload: { force: 'true' },
    });
    expect(response.statusCode).toBe(400);
    expect(deps.store.getSession).not.toHaveBeenCalled();
  });

  it('reports a permission decision already being processed as conflict', async () => {
    vi.mocked(deps.conductor.decidePermission).mockRejectedValueOnce(
      new PermissionDecisionInProgressError('s1', 'tool-1'),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/sessions/s1/permissions/tool-1',
      payload: { behavior: 'allow' },
    });
    expect(response.statusCode).toBe(409);
    expect(deps.permissionResolved).not.toHaveBeenCalled();
  });

  it('returns scope persistence and signals a resolved permission', async () => {
    vi.mocked(deps.conductor.decidePermission).mockImplementationOnce(
      async (_id, _toolUseId, _decision, options) => {
        options?.onScopeSaved?.(false, false);
        return true;
      },
    );
    const response = await app.inject({
      method: 'POST',
      url: '/sessions/s1/permissions/tool-1',
      payload: { behavior: 'allow', scope: 'session' },
    });
    expect(response.json()).toMatchObject({
      decided: true,
      scopeSaved: false,
      actionContinued: false,
    });
    expect(deps.permissionResolved).toHaveBeenCalledWith('s1', 'tool-1');
  });

  it('passes the deciding user to a saved linked-message approval', async () => {
    // The sending turn has usually ended by the time a saved approval is answered, so the
    // delivered message runs for the user who approves it; without one it belongs to nobody.
    const authed = Fastify();
    authed.decorateRequest('localUserId', null);
    authed.addHook('onRequest', async (request) => {
      request.localUserId = 'u1';
    });
    const decidePendingLinkedMessage = vi.fn(async () => true);
    registerSessionControlRoutes(authed, {
      ...deps,
      conductor: { ...deps.conductor, decidePermission: vi.fn(async () => false) },
      decidePendingLinkedMessage,
    });
    try {
      const response = await authed.inject({
        method: 'POST',
        url: '/sessions/s1/permissions/link-1',
        payload: { behavior: 'allow' },
      });
      expect(response.statusCode).toBe(200);
      expect(decidePendingLinkedMessage).toHaveBeenCalledWith(
        's1',
        'link-1',
        expect.objectContaining({ behavior: 'allow' }),
        { userId: 'u1' },
      );
    } finally {
      await authed.close();
    }
  });

  it('preserves attachments when retracting a queued turn', async () => {
    vi.mocked(deps.conductor.dequeue).mockResolvedValueOnce({
      prompt: 'revise this',
      attachments: [{ kind: 'image', mediaType: 'image/png', data: 'AAAA' }],
    });
    const response = await app.inject({
      method: 'POST',
      url: '/sessions/s1/queue/item-1/cancel',
    });
    expect(response.json()).toEqual({
      sessionId: 's1',
      itemId: 'item-1',
      prompt: 'revise this',
      attachments: [{ kind: 'image', mediaType: 'image/png', data: 'AAAA' }],
    });
  });

  it('checks a remembered destination before deciding and stores it only after', async () => {
    // ADR 0036: a refused "Remember" must not quietly turn into a one-off approval, and a
    // card decided elsewhere must never change a secret's destinations.
    let check: 'ok' | 'manage_required' | 'unavailable' = 'manage_required';
    const rememberDestination = vi.fn(
      async (_request: unknown, _id: string, _tool: string, phase: 'check' | 'save') =>
        phase === 'check' ? check : ('ok' as const),
    );
    const routes = Fastify();
    registerSessionControlRoutes(routes, { ...deps, rememberDestination });
    const allow = (payload: object = {}) =>
      routes.inject({
        method: 'POST',
        url: '/sessions/s1/permissions/tool-1',
        payload: { behavior: 'allow', rememberDestination: true, ...payload },
      });
    const refused = await allow();
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ code: 'destination_manage_required' });
    check = 'unavailable';
    expect((await allow()).statusCode).toBe(409);
    expect((await allow({ updatedInput: { url: 'x' } })).statusCode).toBe(400);
    expect(deps.conductor.decidePermission).not.toHaveBeenCalled();
    expect(rememberDestination.mock.calls.map((call) => call[3])).toEqual(['check', 'check']);

    check = 'ok';
    const saved = await allow();
    expect(saved.json()).toMatchObject({ decided: true, destinationRemembered: true });
    expect(rememberDestination.mock.calls.map((call) => call[3]).slice(2)).toEqual([
      'check',
      'save',
    ]);
    // A save that fails after the allow is reported; the allow stands.
    rememberDestination
      .mockImplementationOnce(async () => 'ok')
      .mockRejectedValueOnce(new Error('audit unavailable'));
    expect((await allow()).json()).toMatchObject({ decided: true, destinationRemembered: false });
    // A card someone else decided first is not this allow: nothing is stored.
    vi.mocked(deps.conductor.decidePermission).mockResolvedValueOnce(false);
    expect((await allow()).statusCode).toBe(404);
    expect(rememberDestination.mock.calls.at(-1)?.[3]).toBe('check');
  });

  it('refuses to allow a prompt the requester may not allow, but lets them deny it', async () => {
    const restricted = Fastify();
    const mayAllowPermission = vi.fn(async () => false);
    registerSessionControlRoutes(restricted, { ...deps, mayAllowPermission });
    const allow = await restricted.inject({
      method: 'POST',
      url: '/sessions/s1/permissions/tool-1',
      payload: { behavior: 'allow', scope: 'session' },
    });
    expect(allow.statusCode).toBe(403);
    expect(deps.conductor.decidePermission).not.toHaveBeenCalled();
    const deny = await restricted.inject({
      method: 'POST',
      url: '/sessions/s1/permissions/tool-1',
      payload: { behavior: 'deny' },
    });
    expect(deny.statusCode).toBe(200);
    expect(mayAllowPermission).toHaveBeenCalledOnce();
    await restricted.close();
  });

  // The plaintext is named by the card's bound snapshot, never by the request body: an
  // older app must not let a command receive a value unannounced, and no scope may carry
  // plaintext past the session that showed the warning.
  it('allows a plaintext card once or for this session, only with the acknowledgement', async () => {
    vi.mocked(deps.conductor.secretApprovalSnapshot).mockReturnValue(
      JSON.stringify(brokeredDopplerSnapshot([database], ['DB'])),
    );
    const decide = (payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: '/sessions/s1/permissions/tool-1', payload });

    const older = await decide({ behavior: 'allow', scope: 'session' });
    expect(older.statusCode).toBe(409);
    expect(older.json()).toMatchObject({ code: 'plaintext_update_required' });
    const project = await decide({
      behavior: 'allow',
      scope: 'project',
      plaintextAcknowledged: true,
    });
    expect(project.statusCode).toBe(409);
    expect(project.json()).toMatchObject({ code: 'scope_unavailable' });
    expect(deps.conductor.decidePermission).not.toHaveBeenCalled();

    expect((await decide({ behavior: 'deny' })).statusCode).toBe(200);
    expect((await decide({ behavior: 'allow', plaintextAcknowledged: true })).statusCode).toBe(200);
    const session = await decide({
      behavior: 'allow',
      scope: 'session',
      plaintextAcknowledged: true,
    });
    expect(session.statusCode).toBe(200);
    expect(deps.conductor.decidePermission).toHaveBeenCalledTimes(3);
    expect(vi.mocked(deps.conductor.decidePermission).mock.calls[2]?.[3]).toMatchObject({
      scope: 'session',
    });
  });

  // Standing project rules left the request cards; an older app still offering
  // "30 days" must get an error, not a narrower or wider grant than it showed.
  it('refuses a project or permanent scope from a request card', async () => {
    for (const scope of ['project', 'forever']) {
      const response = await app.inject({
        method: 'POST',
        url: '/sessions/s1/permissions/tool-1',
        payload: { behavior: 'allow', scope },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ code: 'scope_unavailable' });
    }
    expect(deps.conductor.decidePermission).not.toHaveBeenCalled();
  });

  // The route reads what the card allows before the decision withdraws its note; read
  // after, a session answer on a Docker change would silently save nothing.
  it('saves a Docker session answer as exactly the change on the card', async () => {
    const grants = createDockerSessionGrants();
    const docker = Fastify();
    docker.decorateRequest('localUserId', null);
    docker.addHook('onRequest', async (request) => {
      request.localUserId = 'ada';
    });
    registerSessionControlRoutes(docker, { ...deps, dockerSessionGrants: grants });
    const restart = { operation: 'restart_container', container: 'web' };
    const withdraw = grants.offer('s1', 'tool-1', 'verity_docker', restart);
    vi.mocked(deps.conductor.decidePermission).mockImplementationOnce(async () => {
      withdraw();
      return true;
    });
    const response = await docker.inject({
      method: 'POST',
      url: '/sessions/s1/permissions/tool-1',
      payload: { behavior: 'allow', scope: 'session' },
    });
    expect(response.json()).toMatchObject({ decided: true, scopeSaved: true });
    expect(grants.covers('s1', 'ada', restart)).toBe(true);
    expect(grants.covers('s1', 'ada', { ...restart, container: 'db' })).toBe(false);
    await docker.close();
  });

  it('decides a card without plaintext as before', async () => {
    vi.mocked(deps.conductor.secretApprovalSnapshot).mockReturnValue(
      JSON.stringify(brokeredDopplerSnapshot([database])),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/sessions/s1/permissions/tool-1',
      payload: { behavior: 'allow', scope: 'session' },
    });
    expect(response.statusCode).toBe(200);
  });

  describe('protected secrets (ADR 0038)', () => {
    const approval = {
      statement: {
        v: 1,
        kind: 'http',
        safe: 'a'.repeat(64),
        approvalId: 'AAECAwQFBgcICQoLDA0ODw',
        deviceKeyId: 'c'.repeat(64),
        issuedAt: '2026-12-12T10:00:00Z',
        expiresAt: '2026-12-12T10:05:00Z',
        projectId: 'shop',
        secrets: [
          {
            alias: 'DB',
            secretId: 's1',
            version: 1,
            ownerProjectId: 'shop',
            valueSha256: 'b'.repeat(64),
          },
        ],
        requestSha256: 'd'.repeat(64),
        host: 'db.example.com',
      },
      signature: 'A'.repeat(86),
    };
    const routesWith = (check: Awaited<ReturnType<SignedCheck>>) => {
      const signedApprovals = {
        check: vi.fn<SignedCheck>(async () => check),
        hold: { hold: vi.fn((): 'held' | 'busy' | 'full' => 'held'), drop: vi.fn() },
      };
      const routes = Fastify();
      registerSessionControlRoutes(routes, { ...deps, signedApprovals });
      const allow = (payload: object = {}) =>
        routes.inject({
          method: 'POST',
          url: '/sessions/s1/permissions/tool-1',
          payload: { behavior: 'allow', ...payload },
        });
      return { signedApprovals, allow };
    };

    it('refuses an allow the check refuses, before the card is decided', async () => {
      const { signedApprovals, allow } = routesWith({
        ok: false,
        status: 409,
        code: 'device_approval_required',
        error: 'Approve on your device.',
      });
      const response = await allow({ scope: 'session' });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        code: 'device_approval_required',
        error: 'Approve on your device.',
      });
      expect(signedApprovals.check).toHaveBeenCalledWith('s1', 'tool-1', {
        approval: undefined,
        scope: 'session',
        edited: false,
      });
      expect(deps.conductor.decidePermission).not.toHaveBeenCalled();
      expect(signedApprovals.hold.hold).not.toHaveBeenCalled();
    });

    it('holds the statement before the card is decided, since the run starts at once', async () => {
      const { signedApprovals, allow } = routesWith({ ok: true });
      vi.mocked(deps.conductor.decidePermission).mockImplementationOnce(async () => {
        expect(signedApprovals.hold.hold).toHaveBeenCalledWith('s1', 'tool-1', approval);
        return true;
      });
      expect((await allow({ deviceApproval: approval })).statusCode).toBe(200);
      expect(signedApprovals.hold.drop).not.toHaveBeenCalled();
    });

    it('lets the first held statement decide, refusing a second allow of the card', async () => {
      const { signedApprovals, allow } = routesWith({ ok: true });
      signedApprovals.hold.hold.mockReturnValueOnce('busy');
      const refused = await allow({ deviceApproval: approval });
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ code: 'permission_decision_in_progress' });
      signedApprovals.hold.hold.mockReturnValueOnce('full');
      const full = await allow({ deviceApproval: approval });
      expect(full.statusCode).toBe(503);
      expect(full.json()).toMatchObject({ code: 'device_approval_capacity' });
      expect(deps.conductor.decidePermission).not.toHaveBeenCalled();
      expect(signedApprovals.hold.drop).not.toHaveBeenCalled();
    });

    it('drops the statement when the allow did not decide the card', async () => {
      const { signedApprovals, allow } = routesWith({ ok: true });
      vi.mocked(deps.conductor.decidePermission).mockResolvedValueOnce(false);
      expect((await allow({ deviceApproval: approval })).statusCode).toBe(404);
      vi.mocked(deps.conductor.decidePermission).mockRejectedValueOnce(
        new PermissionDecisionInProgressError('s1', 'tool-1'),
      );
      expect((await allow({ deviceApproval: approval })).statusCode).toBe(409);
      expect(signedApprovals.hold.drop).toHaveBeenCalledTimes(2);
      expect(signedApprovals.hold.drop).toHaveBeenCalledWith('s1', 'tool-1', approval);
      // An allow that held nothing has nothing of its own to drop.
      vi.mocked(deps.conductor.decidePermission).mockResolvedValueOnce(false);
      expect((await allow()).statusCode).toBe(404);
      expect(signedApprovals.hold.drop).toHaveBeenCalledTimes(2);
    });

    it('refuses a statement a server without the Safe cannot check, and a malformed one', async () => {
      const unsigned = await app.inject({
        method: 'POST',
        url: '/sessions/s1/permissions/tool-1',
        payload: { behavior: 'allow', deviceApproval: approval },
      });
      expect(unsigned.statusCode).toBe(409);
      expect(unsigned.json()).toMatchObject({ code: 'device_approval_unavailable' });
      const malformed = await app.inject({
        method: 'POST',
        url: '/sessions/s1/permissions/tool-1',
        payload: { behavior: 'allow', deviceApproval: { ...approval, signature: 'x' } },
      });
      expect(malformed.statusCode).toBe(400);
      // Its schema bounds how long a statement lives, and so how long it is held.
      const longLived = await app.inject({
        method: 'POST',
        url: '/sessions/s1/permissions/tool-1',
        payload: {
          behavior: 'allow',
          deviceApproval: {
            ...approval,
            statement: { ...approval.statement, expiresAt: '2026-12-13T10:00:00Z' },
          },
        },
      });
      expect(longLived.statusCode).toBe(400);
      expect(deps.conductor.decidePermission).not.toHaveBeenCalled();
    });
  });
});

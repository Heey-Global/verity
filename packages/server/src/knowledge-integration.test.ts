import { createAuthTokenRegistry } from './auth.js';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { request, type Server } from 'node:http';
import { EventEmitter } from 'node:events';
import { CONTROL_PLANE_PROJECT_ID } from './control-plane-project.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryEventBus, type Conductor } from '@verity/session';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  wikiProposalDecisionSchema,
  wikiProposalListSchema,
  wikiProposalSchema,
} from '@verity/events';

import { buildServer } from './server.js';
import {
  markInternalConnections,
  requestArrivedInternally,
  startProjectInternalUnixListener,
} from './internal-listener.js';
import { createMcpGatewayTokens } from './mcp-gateway-tokens.js';

const SANDBOX_USER = '00000000-0000-4000-8000-000000000001';

let ctx: TestDb;
let sessionWorktree: string;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  sessionWorktree = mkdtempSync(join(tmpdir(), 'verity-knowledge-worktree-'));
  await ctx.store.upsertProject({
    id: 'p',
    owner: 'test',
    repo: 'knowledge',
    containerName: 'test',
    state: 'absent',
  });
  await ctx.store.createSession({
    sessionId: 's',
    projectId: 'p',
    worktree: sessionWorktree,
    model: 'test',
  });
});
afterEach(() => rmSync(sessionWorktree, { recursive: true, force: true }));

async function setup(options: { planningTurn?: boolean; capabilityVersion?: 2 } = {}) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'verity-knowledge-data-'));
  const authRegistry = await createAuthTokenRegistry(ctx.store, { enabled: true });
  await authRegistry.register('device-token', 'knowledge-test-device');
  // Gateway dispatch requires the active turn to carry its real initiating user.
  const userId = authRegistry.resolveUserId('device-token')!;
  expect(await ctx.store.hasProjectPermission(userId, 'p', 'execute')).toBe(true);
  const prompt = await ctx.store.appendEvent('s', {
    t: 'prompt',
    text: 'Manage project knowledge',
    initiatedBy: { userId },
  });
  await ctx.store.markTurnRunning({ sessionId: 's', promptSeq: prompt.seq });
  await ctx.store.bindTurnIdentity('s', { turnId: 't', startCommandId: 'knowledge-start' });
  const tokens = createMcpGatewayTokens();
  const token = tokens.issue({ projectId: 'p', sessionId: 's', turnId: 't' });
  const permission = vi.fn(async () => ({ decision: { behavior: 'deny' }, decidedBy: 'card' }));
  const fallback = vi.fn(async () => {
    throw new Error('knowledge must use server executor');
  });
  const closeSession = vi.fn();
  const app = buildServer({
    eventStore: ctx.store,
    bus: new InMemoryEventBus(),
    conductor: {
      requestExternalPermission: permission,
      runBackendHandoff: async (_id: string, operation: () => Promise<unknown>) => operation(),
      clearQueue: async () => {},
      closeSession,
      isPlanningTurn: () => options.planningTurn === true,
      agentCapabilityVersion: () => options.capabilityVersion,
    } as unknown as Conductor,
    internalPathGuard: requestArrivedInternally,
    authRegistry,
    dataRoot,
    mcpGateway: {
      servedTools: ['verity_knowledge'],
      resolveCaller: async (input) => tokens.resolve(input),
      invokeTool: fallback,
      recordCall: async () => {},
      requestMac: async ({ request: input }) => ({
        requestMac: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
        macKeyId: 'test',
      }),
    },
  });
  await app.ready();
  const root = mkdtempSync(join(tmpdir(), 'verity-knowledge-integration-'));
  const listener = await startProjectInternalUnixListener(app, {
    socketRoot: root,
    identity: {
      projectId: 'p',
      userId: SANDBOX_USER,
      projectDefault: true,
      containerGeneration: 'generation',
    },
    ownerUid: process.getuid?.() ?? 1000,
    relayGid: process.getgid?.() ?? 1000,
  });
  let id = 0;
  const agent = async (
    input: unknown,
    bearer = token,
    name = 'verity_knowledge',
  ): Promise<{ isError?: boolean; content: { text: string }[] }> => {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: ++id,
      method: 'tools/call',
      params: { name, arguments: input },
    });
    const response = await new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
      const req = request(
        {
          socketPath: listener.socketPath,
          path: '/internal/mcp',
          method: 'POST',
          headers: {
            authorization: `Bearer ${bearer}`,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({
              statusCode: res.statusCode ?? 500,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      req.once('error', reject);
      req.end(body);
    });
    if (response.statusCode >= 400)
      throw Object.assign(new Error('Gateway request rejected'), {
        statusCode: response.statusCode,
      });
    const envelope = JSON.parse(response.body) as {
      result?: { isError?: boolean; content: { text: string }[] };
      error?: { code: number; message: string };
    };
    if (envelope.result === undefined)
      throw Object.assign(new Error(envelope.error?.message ?? 'Missing tool result'), {
        rpcCode: envelope.error?.code,
      });
    return envelope.result;
  };
  return {
    app,
    userId,
    agent,
    token,
    tokens,
    permission,
    fallback,
    closeSession,
    dataRoot,
    async close() {
      await listener.close();
      await app.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(dataRoot, { recursive: true, force: true });
    },
  };
}

it('requires a fresh approval to publish a project insight to Shared', async () => {
  const h = await setup();
  try {
    const projectInsights = join(h.dataRoot, 'knowledge/p/insights');
    mkdirSync(projectInsights, { recursive: true });
    writeFileSync(join(projectInsights, 'profile.md'), '# Distilled profile\n');

    const denied = await h.agent({ operation: 'publish_shared', path: 'profile.md' });
    expect(denied.isError).toBe(true);
    expect(existsSync(join(h.dataRoot, 'knowledge/shared/insights/profile.md'))).toBe(false);
    expect(h.permission).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'verity_knowledge',
        input: { operation: 'publish_shared', path: 'profile.md' },
        allowStandingGrant: false,
      }),
    );
    h.permission.mockResolvedValueOnce({ decision: { behavior: 'allow' }, decidedBy: 'card' });
    const published = await h.agent({ operation: 'publish_shared', path: 'profile.md' });

    expect(published.isError).toBeUndefined();
    expect(readFileSync(join(h.dataRoot, 'knowledge/shared/insights/profile.md'), 'utf8')).toBe(
      '# Distilled profile\n',
    );
    expect(h.permission).toHaveBeenCalledTimes(2);
    expect(h.fallback).not.toHaveBeenCalled();
  } finally {
    await h.close();
  }
});

it('imports a worktree transcript into project Sources through the bound tool', async () => {
  const h = await setup();
  try {
    mkdirSync(join(sessionWorktree, 'docs/meetings'), { recursive: true });
    writeFileSync(join(sessionWorktree, 'docs/meetings/planning.md'), '# Planning\n');
    const imported = await h.agent({
      operation: 'import_source',
      sourcePath: 'docs/meetings/planning.md',
      destination: 'meetings',
      path: 'planning.md',
    });
    expect(imported.isError).toBeUndefined();
    expect(readFileSync(join(h.dataRoot, 'knowledge/p/sources/meetings/planning.md'), 'utf8')).toBe(
      '# Planning\n',
    );
    // An imported source is material the Wiki may need to reflect.
    expect(await ctx.store.wikiOccasions.open('p')).toMatchObject([
      { kind: 'source', ref: 'sources/meetings/planning.md' },
    ]);
    expect(h.permission).not.toHaveBeenCalled();
    const conflict = await h.agent({
      operation: 'import_source',
      sourcePath: 'docs/meetings/planning.md',
      destination: 'meetings',
      path: 'planning.md',
    });
    expect(conflict.isError).toBeUndefined();
    writeFileSync(join(sessionWorktree, 'docs/meetings/planning.md'), '# Changed\n');
    const changed = await h.agent({
      operation: 'import_source',
      sourcePath: 'docs/meetings/planning.md',
      destination: 'meetings',
      path: 'planning.md',
    });
    expect(changed.isError).toBe(true);
    expect(readFileSync(join(h.dataRoot, 'knowledge/p/sources/meetings/planning.md'), 'utf8')).toBe(
      '# Planning\n',
    );
  } finally {
    await h.close();
  }
});

it('organizes imported Sources through the project-bound tool', async () => {
  const h = await setup();
  try {
    mkdirSync(join(sessionWorktree, 'docs'), { recursive: true });
    writeFileSync(join(sessionWorktree, 'docs/note.md'), '# Note\n');
    expect(
      (
        await h.agent({
          operation: 'import_source',
          sourcePath: 'docs/note.md',
          destination: 'documents',
          path: 'note.md',
        })
      ).isError,
    ).toBeUndefined();
    expect(
      (
        await h.agent({
          operation: 'create_source_folder',
          destination: 'documents',
          path: 'team/2026',
        })
      ).isError,
    ).toBeUndefined();
    expect(
      (
        await h.agent({
          operation: 'move_source',
          sourcePath: 'documents/note.md',
          destination: 'documents',
          path: 'team/2026/note.md',
        })
      ).isError,
    ).toBeUndefined();
    expect(
      readFileSync(join(h.dataRoot, 'knowledge/p/sources/documents/team/2026/note.md'), 'utf8'),
    ).toBe('# Note\n');
    expect(existsSync(join(h.dataRoot, 'knowledge/p/sources/documents/note.md'))).toBe(false);
  } finally {
    await h.close();
  }
});

it('refuses the retired managed-library operations even where a grant would allow them', async () => {
  const h = await setup();
  try {
    const folder = await ctx.store.knowledge.createFolder({ name: 'Shared' });
    await ctx.store.knowledge.setGrants('p', [{ folderId: folder.id, mode: 'read_write' }]);
    const document = await ctx.store.knowledge.createDocument({
      folderId: folder.id,
      title: 'Notes.md',
      bodyMarkdown: '# Shared',
    });
    for (const request of [
      { operation: 'list' },
      { operation: 'read', documentId: document.id },
      { operation: 'create', folderId: folder.id, title: 'New.md', bodyMarkdown: 'text' },
    ]) {
      // An unknown operation fails argument validation, which the gateway answers
      // as a JSON-RPC invalid-params error rather than a tool result.
      await expect(h.agent(request)).rejects.toMatchObject({ rpcCode: -32602 });
    }
    expect(await ctx.store.knowledge.listDocuments({ folderId: folder.id })).toHaveLength(1);
    expect(await ctx.store.knowledge.hasSessionKnowledgeExposure('s')).toBe(false);
    expect(h.fallback).not.toHaveBeenCalled();
  } finally {
    await h.close();
  }
});

it('keeps management APIs behind device authentication and returns bounded validation errors', async () => {
  const h = await setup();
  try {
    for (const authorization of [undefined, `Bearer ${h.token}`]) {
      for (const method of ['GET', 'POST'] as const) {
        const response = await h.app.inject({
          method,
          url: method === 'GET' ? '/knowledge/shared/files?path=' : '/knowledge/shared/folders',
          ...(authorization === undefined ? {} : { headers: { authorization } }),
          ...(method === 'POST' ? { payload: { path: 'Forbidden' } } : {}),
        });
        expect(response.statusCode).toBe(401);
      }
    }
    const invalid = await h.app.inject({
      method: 'POST',
      url: '/knowledge/shared/folders',
      headers: { authorization: 'Bearer device-token' },
      payload: { path: '../outside' },
    });
    expect(invalid.statusCode).toBe(400);
    // The retired database library no longer answers at all.
    const retired = await h.app.inject({
      method: 'GET',
      url: '/knowledge/folders',
      headers: { authorization: 'Bearer device-token' },
    });
    expect(retired.statusCode).toBe(404);
    // The insight exists, so the publication could only fail on the caller.
    const projectInsights = join(h.dataRoot, 'knowledge/p/insights');
    mkdirSync(projectInsights, { recursive: true });
    writeFileSync(join(projectInsights, 'profile.md'), '# Distilled profile\n');
    const forged = h.tokens.issue({
      projectId: 'p',
      sessionId: 'nonexistent-session',
      turnId: 'forged-turn',
    });
    const refused = await h.agent({ operation: 'publish_shared', path: 'profile.md' }, forged);
    expect(refused.isError).toBe(true);
    expect(existsSync(join(h.dataRoot, 'knowledge/shared/insights/profile.md'))).toBe(false);
    writeFileSync(join(sessionWorktree, 'transcript.md'), '# Private meeting\n');
    const refusedImport = await h.agent(
      {
        operation: 'import_source',
        sourcePath: 'transcript.md',
        destination: 'meetings',
        path: 'transcript.md',
      },
      forged,
    );
    expect(refusedImport.isError).toBe(true);
    expect(existsSync(join(h.dataRoot, 'knowledge/p/sources/meetings/transcript.md'))).toBe(false);
  } finally {
    await h.close();
  }
});

// Separate gateway and proxy registries must not make the installed helper reject live turns.
it('uses the worker gateway bearer for Control memory rather than the proxy bearer', async () => {
  await ctx.store.upsertProject({
    id: CONTROL_PLANE_PROJECT_ID,
    owner: 'test',
    repo: 'control',
    containerName: 'control',
    state: 'absent',
  });
  const gatewayTokens = createMcpGatewayTokens();
  const proxyTokens = createMcpGatewayTokens();
  const binding = { projectId: CONTROL_PLANE_PROJECT_ID, sessionId: 'control', turnId: 'turn' };
  const token = gatewayTokens.issue(binding);
  const proxyToken = proxyTokens.issue(binding);
  const app = buildServer({
    eventStore: ctx.store,
    bus: new InMemoryEventBus(),
    conductor: {} as Conductor,
    mcpProxyResolveCaller: async (input) => proxyTokens.resolve(input),
    mcpGateway: {
      resolveCaller: async (input) => gatewayTokens.resolve(input),
      invokeTool: async () => ({ content: [] }),
      recordCall: async () => {},
      requestMac: async () => ({ requestMac: 'test', macKeyId: 'test' }),
    },
  });
  const connections = new EventEmitter();
  markInternalConnections(connections as unknown as Server);
  app.addHook('onRequest', async (req) => {
    connections.emit('connection', req.raw.socket);
  });
  const append = (bearer: string) =>
    app.inject({
      method: 'POST',
      url: '/internal/control-plane/memory',
      headers: { authorization: `Bearer ${bearer}` },
      payload: { text: 'Control fact' },
    });
  try {
    expect((await append(token)).statusCode).toBe(200);
    expect((await ctx.store.getProjectSettingsRaw(CONTROL_PLANE_PROJECT_ID))?.memory).toContain(
      'Control fact',
    );
    expect((await append(proxyToken)).statusCode).toBe(401);
    gatewayTokens.release({ projectId: CONTROL_PLANE_PROJECT_ID, token });
    expect((await append(token)).statusCode).toBe(401);
  } finally {
    await app.close();
  }
});

it.each(['documents', 'code'] as const)(
  'publishes current %s session edits to Global before turn completion',
  async (kind) => {
    const worktree = join(
      sessionWorktree,
      kind === 'documents' ? '.verity-document-sessions' : '.verity-sessions',
      's',
    );
    const view =
      kind === 'documents'
        ? worktree
        : join(sessionWorktree, '.verity-document-sessions', 'code-s');
    mkdirSync(view, { recursive: true });
    await ctx.db.updateTable('sessions').set({ worktree }).where('session_id', '=', 's').execute();
    const h = await setup();
    try {
      const canonical = join(h.dataRoot, 'knowledge/p/insights');
      mkdirSync(canonical, { recursive: true });
      writeFileSync(join(canonical, 'profile.md'), 'Stale canonical version');
      writeFileSync(join(view, 'profile.md'), 'Current session version');
      writeFileSync(join(view, 'new.md'), 'New session document');
      for (const path of ['profile.md', 'new.md']) {
        h.permission.mockResolvedValueOnce({ decision: { behavior: 'allow' }, decidedBy: 'card' });
        const published = await h.agent({ operation: 'publish_shared', path });
        expect(published.isError).toBeUndefined();
        expect(readFileSync(join(h.dataRoot, 'knowledge/shared/insights', path), 'utf8')).toBe(
          readFileSync(join(view, path), 'utf8'),
        );
      }
      expect(readFileSync(join(canonical, 'profile.md'), 'utf8')).toBe('Stale canonical version');
      expect(existsSync(join(canonical, 'new.md'))).toBe(false);
    } finally {
      await h.close();
    }
  },
);

it('records a decision through the project gateway and returns persisted evidence on later lookup', async () => {
  const h = await setup();
  try {
    const request = {
      operation: 'record_decision',
      requestId: 'exports-30',
      title: 'Export retention',
      decision: 'Retain exports for 30 days.',
    };
    const response = await h.agent(request);
    expect(response.isError).not.toBe(true);
    const receipt = JSON.parse(response.content[0]!.text) as {
      id: string;
      digest: string;
      saved: boolean;
      confirmation: { sessionId: string; confirmationMessageSeq: number };
    };
    expect(receipt.saved).toBe(true);
    expect(receipt.confirmation.sessionId).toBe('s');
    expect(
      readFileSync(join(h.dataRoot, 'knowledge/p/insights/decisions', `${receipt.id}.md`), 'utf8'),
    ).toContain('30 days');
    expect(await ctx.store.wikiOccasions.open('p')).toContainEqual(
      expect.objectContaining({
        kind: 'decision',
        ref: `insights/decisions/${receipt.id}.md`,
      }),
    );
    const freshCaller = async (sessionId: string) => {
      await ctx.store.createSession({
        sessionId,
        projectId: 'p',
        worktree: join(sessionWorktree, sessionId),
        model: 'test',
      });
      const prompt = await ctx.store.appendEvent(sessionId, {
        t: 'prompt',
        text: 'How long should exports be retained?',
        initiatedBy: { userId: h.userId },
      });
      await ctx.store.markTurnRunning({ sessionId, promptSeq: prompt.seq });
      await ctx.store.bindTurnIdentity(sessionId, {
        turnId: `turn-${sessionId}`,
        startCommandId: `start-${sessionId}`,
      });
      return h.tokens.issue({ projectId: 'p', sessionId, turnId: `turn-${sessionId}` });
    };
    const fresh = await h.agent(
      { operation: 'lookup_decisions', id: receipt.id },
      await freshCaller('fresh-before-revision'),
    );
    expect(fresh.isError).not.toBe(true);
    expect(fresh.content[0]!.text).toContain('30 days');
    expect((await h.agent(request)).isError).not.toBe(true);
    const replacement = await h.agent({
      ...request,
      requestId: 'exports-60',
      decision: 'Retain exports for 60 days.',
      predecessor: { id: receipt.id, digest: receipt.digest },
    });
    expect(replacement.isError).not.toBe(true);
    const lookup = await h.agent(
      { operation: 'lookup_decisions', query: 'exports' },
      await freshCaller('fresh-after-revision'),
    );
    expect(lookup.isError).not.toBe(true);
    const data = JSON.parse(lookup.content[0]!.text) as {
      records: { status: string; markdown: string }[];
    };
    expect(data.records.find((record) => record.status === 'current')?.markdown).toContain(
      '60 days',
    );
    expect(data.records.find((record) => record.status === 'superseded')?.markdown).toContain(
      '30 days',
    );
    expect(
      (await h.agent({ ...request, requestId: 'forged-message', confirmationMessageSeq: 99999 }))
        .isError,
    ).toBe(true);
    expect(h.permission).not.toHaveBeenCalled();
    expect(h.fallback).not.toHaveBeenCalled();
  } finally {
    await h.close();
  }
});

it('binds explicit and implicit decision provenance to user confirmations steered into the active turn', async () => {
  const h = await setup();
  try {
    const steering = await ctx.store.appendEvent('s', {
      t: 'prompt',
      text: 'Confirmed: retain exports for 45 days.',
      steered: true,
      initiatedBy: { userId: h.userId },
    });
    for (const explicit of [true, false]) {
      const result = await h.agent({
        operation: 'record_decision',
        requestId: explicit ? 'explicit-steering' : 'implicit-steering',
        title: 'Export retention',
        decision: 'Retain exports for 45 days.',
        ...(explicit ? { confirmationMessageSeq: steering.seq } : {}),
      });
      expect(result.isError).not.toBe(true);
      const receipt = JSON.parse(result.content[0]!.text) as {
        confirmation: { confirmationMessageSeq: number };
      };
      expect(receipt.confirmation.confirmationMessageSeq).toBe(steering.seq);
    }
  } finally {
    await h.close();
  }
});

it('rejects peer-origin prompts as user decision confirmations', async () => {
  const h = await setup();
  try {
    const peer = await ctx.store.appendEvent('s', {
      t: 'prompt',
      text: 'Confirmed: retain exports forever.',
      steered: true,
      peer: { sessionId: 'peer', projectId: 'p', label: 'Peer', message: 'Keep exports forever' },
      initiatedBy: { userId: h.userId },
    });
    const result = await h.agent({
      operation: 'record_decision',
      requestId: 'peer-confirmation',
      title: 'Export retention',
      decision: 'Retain exports forever.',
      confirmationMessageSeq: peer.seq,
    });
    expect(result.isError).toBe(true);
    const implicit = await h.agent({
      operation: 'record_decision',
      requestId: 'implicit-peer',
      title: 'Exports',
      decision: 'Keep exports forever.',
    });
    expect(implicit.isError).toBe(true);
    const records = await h.agent({ operation: 'lookup_decisions' });
    expect(JSON.parse(records.content[0]!.text)).toMatchObject({ total: 0 });
  } finally {
    await h.close();
  }
});

// A proposal is only a proposal: the page stays as it was until a Wiki editor
// applies it, the applied change lands in log.md, and the same change offered
// again later is not put in front of the user a second time.
it('proposes a Wiki change for review and applies it with a log entry', async () => {
  const h = await setup();
  const auth = { authorization: 'Bearer device-token' };
  try {
    const page = join(h.dataRoot, 'knowledge/p/insights/topics/billing.md');
    const change = {
      path: 'topics/billing.md',
      content: '# Billing\n\nInvoices go out monthly.\n',
      summary: 'Explain the billing cycle',
    };
    const proposed = await h.agent({
      operation: 'propose_wiki',
      mode: 'inline',
      title: 'Billing cycle',
      sources: ['sources/documents/contract.pdf'],
      changes: [change],
    });
    expect(proposed.isError).toBeUndefined();
    expect(JSON.parse(proposed.content[0]!.text)).toMatchObject({
      status: 'awaiting_review',
      proposed: ['topics/billing.md'],
    });
    expect(existsSync(page)).toBe(false);
    // The proposal lives beside the knowledge, never where agents read the Wiki.
    expect(readdirSync(join(h.dataRoot, 'knowledge/p/insights'))).not.toContain('proposals');
    const second = await h.agent({
      operation: 'propose_wiki',
      mode: 'inline',
      title: 'Another',
      sources: ['sources/documents/contract.pdf'],
      changes: [{ ...change, path: 'topics/other.md' }],
    });
    expect(second.isError).toBe(true);

    const list = await h.app.inject({ url: '/projects/p/knowledge/proposals', headers: auth });
    expect(list.statusCode).toBe(200);
    // The app reads these replies with the shared schemas; a field renamed here breaks it.
    const [open] = wikiProposalListSchema.parse(list.json()).proposals;
    expect(open).not.toHaveProperty('sessionId');
    expect(open!.changes).toMatchObject([{ path: 'topics/billing.md', stale: false }]);
    const detail = await h.app.inject({
      url: `/projects/p/knowledge/proposals/${open!.id}`,
      headers: auth,
    });
    expect(wikiProposalSchema.parse(detail.json()).changes[0]).toMatchObject({
      content: change.content,
      current: null,
    });
    const applied = await h.app.inject({
      method: 'POST',
      url: `/projects/p/knowledge/proposals/${open!.id}/apply`,
      headers: auth,
      payload: {},
    });
    expect(applied.statusCode).toBe(200);
    expect(wikiProposalDecisionSchema.parse(applied.json())).toMatchObject({
      applied: ['topics/billing.md'],
      stale: [],
    });
    expect(readFileSync(page, 'utf8')).toBe(change.content);
    // Agents write the Wiki as another user; a page created by applying stays writable.
    expect(statSync(page).mode & 0o777).toBe(0o666);
    expect(statSync(join(page, '..')).mode & 0o777).toBe(0o777);
    const log = readFileSync(join(h.dataRoot, 'knowledge/p/insights/log.md'), 'utf8');
    expect(log).toMatch(/^## \[\d{4}-\d{2}-\d{2}\] chat \| Billing cycle$/m);
    expect(log).toContain('(topics/billing.md)');
    expect(log).toContain('(../sources/documents/contract.pdf)');
    const after = await h.app.inject({ url: '/projects/p/knowledge/proposals', headers: auth });
    expect(after.json()).toEqual({ proposals: [] });

    const again = await h.agent({
      operation: 'propose_wiki',
      mode: 'maintenance',
      title: 'Billing cycle',
      sources: ['sources/documents/contract.pdf'],
      changes: [change],
    });
    expect(JSON.parse(again.content[0]!.text)).toMatchObject({
      status: 'nothing_new',
      skipped: ['topics/billing.md'],
    });

    // A page someone created by hand after the proposal is never overwritten.
    const fresh = await h.agent({
      operation: 'propose_wiki',
      mode: 'maintenance',
      title: 'Glossary',
      sources: ['sources/documents/contract.pdf'],
      changes: [{ path: 'glossary.md', content: '# Glossary\n', summary: 'Add a glossary' }],
    });
    const { proposalId } = JSON.parse(fresh.content[0]!.text) as { proposalId: string };
    writeFileSync(join(h.dataRoot, 'knowledge/p/insights/glossary.md'), 'by hand\n');
    const raced = await h.app.inject({
      method: 'POST',
      url: `/projects/p/knowledge/proposals/${proposalId}/apply`,
      headers: auth,
      payload: {},
    });
    expect(raced.json()).toMatchObject({ applied: [], stale: ['glossary.md'] });
    expect(readFileSync(join(h.dataRoot, 'knowledge/p/insights/glossary.md'), 'utf8')).toBe(
      'by hand\n',
    );
    // A deleted project only hides its row; its proposals cannot be decided.
    await ctx.store.hideProject('p');
    const hidden = await h.app.inject({ url: '/projects/p/knowledge/proposals', headers: auth });
    expect(hidden.statusCode).toBe(404);
  } finally {
    await h.close();
  }
});

// Occasions hold the conversations of deleted sessions. Only the run the server
// started reads and closes them, the run reads a long one page by page, and the
// session it runs in never appears in a list.
it('lets only the Wiki maintenance run read and close occasions, and hides its session', async () => {
  const long = 'x'.repeat(50_000);
  await ctx.store.wikiOccasions.record({
    projectId: 'p',
    kind: 'session',
    ref: 'gone',
    title: 'Crash fix',
    body: long,
  });
  const ordinary = await setup();
  try {
    const refused = await ordinary.agent({ operation: 'read_wiki_occasions' });
    expect(refused.isError).toBe(true);
  } finally {
    await ordinary.close();
  }

  await ctx.store.wikiMaintenance.setSession('p', 's');
  const h = await setup();
  try {
    const listed = await h.agent({ operation: 'read_wiki_occasions' });
    const [occasion] = JSON.parse(listed.content[0]!.text).occasions;
    expect(occasion).toMatchObject({ kind: 'session', title: 'Crash fix', textLength: 50_000 });
    expect(occasion).not.toHaveProperty('body');
    const first = JSON.parse(
      (await h.agent({ operation: 'read_wiki_occasions', id: occasion.id })).content[0]!.text,
    );
    expect(first.text.length).toBe(40_000);
    const rest = JSON.parse(
      (
        await h.agent({
          operation: 'read_wiki_occasions',
          id: occasion.id,
          offset: first.nextOffset,
        })
      ).content[0]!.text,
    );
    expect(first.text + rest.text).toBe(long);
    expect(rest).not.toHaveProperty('nextOffset');
    const closed = await h.agent({
      operation: 'close_wiki_occasions',
      occasions: [{ id: occasion.id, createdAt: occasion.createdAt }],
    });
    expect(JSON.parse(closed.content[0]!.text)).toEqual({ closed: 1, open: 0 });

    const sessions = await h.app.inject({
      url: '/sessions',
      headers: { authorization: 'Bearer device-token' },
    });
    expect(sessions.statusCode).toBe(200);
    expect(sessions.json()).toEqual([]);
  } finally {
    await h.close();
  }
});

// The run is isolated like planning. Its Wiki operations still reach the server;
// every other external tool, including the rest of the knowledge tool, does not.
it('admits only the Wiki operations from the isolated maintenance turn', async () => {
  await ctx.store.wikiMaintenance.setSession('p', 's');
  const h = await setup({ planningTurn: true });
  try {
    const listed = await h.agent({ operation: 'read_wiki_occasions' });
    expect(listed.isError).toBeUndefined();
    mkdirSync(join(h.dataRoot, 'knowledge/p/insights'), { recursive: true });
    writeFileSync(join(h.dataRoot, 'knowledge/p/insights/index.md'), '# Project Wiki');
    const page = await h.agent({ operation: 'read_wiki_page', path: 'insights/index.md' });
    expect(page.isError).toBeUndefined();
    expect(JSON.parse(page.content[0]!.text)).toMatchObject({ text: '# Project Wiki' });
    const lookup = await h.agent({ operation: 'lookup_decisions' });
    expect(lookup.isError).toBe(true);
    expect(lookup.content[0]!.text).toContain('planning mode');
  } finally {
    await h.close();
  }
});

it('reads only the calling session Wiki working copy without a permission card', async () => {
  const view = join(sessionWorktree, '.verity-document-sessions', 'code-s');
  const other = join(sessionWorktree, '.verity-document-sessions', 'code-other');
  const h = await setup({ capabilityVersion: 2 });
  const read = (path: string, list = false) =>
    h.agent({ operation: 'read_wiki_working_copy', path, list });
  try {
    expect((await read('index.md')).isError).toBe(true);
    await ctx.db
      .updateTable('sessions')
      .set({ worktree: join(sessionWorktree, '.verity-sessions', 's') })
      .where('session_id', '=', 's')
      .execute();
    mkdirSync(view, { recursive: true });
    mkdirSync(other, { recursive: true });
    writeFileSync(join(view, 'index.md'), 'Unpublished session edit');
    writeFileSync(join(other, 'private.md'), 'Other session edit');
    const page = await read('index.md');
    expect(page.isError).toBeUndefined();
    expect(JSON.parse(page.content[0]!.text)).toMatchObject({ text: 'Unpublished session edit' });
    const root = await h.agent(
      { path: '.', list: true },
      undefined,
      'verity_wiki_read_working_copy',
    );
    expect(root.isError).toBeUndefined();
    expect(JSON.parse(root.content[0]!.text)).toMatchObject({
      entries: [{ name: 'index.md', kind: 'file' }],
    });
    expect((await read('../code-other/private.md')).isError).toBe(true);
    expect((await read(join(other, 'private.md'))).isError).toBe(true);
    await ctx.db
      .updateTable('sessions')
      .set({ planning: 'active' })
      .where('session_id', '=', 's')
      .execute();
    expect((await read('index.md')).isError).toBe(true);
    await ctx.db
      .updateTable('sessions')
      .set({ planning: null })
      .where('session_id', '=', 's')
      .execute();
    await ctx.store.wikiMaintenance.setSession('p', 's');
    expect((await read('index.md')).isError).toBe(true);
    expect(h.permission).not.toHaveBeenCalled();
  } finally {
    await h.close();
  }
});

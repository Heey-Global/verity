import type { AgentEvent } from '@verity/events';
import type { EventStore, SafeSecretRow } from '@verity/store';
import type { FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import {
  classifyPermissionTool,
  mayAllowPermission,
  pendingPermissionTool,
} from './permission-decision-authority.js';

describe('classifyPermissionTool', () => {
  it('recognizes the brokered tools bare and behind an MCP server prefix', () => {
    expect(classifyPermissionTool('verity_secret_run')).toBe('secret');
    expect(classifyPermissionTool('mcp__verity__verity_secret_run')).toBe('secret');
    expect(classifyPermissionTool('verity_http_request')).toBe('network');
    expect(classifyPermissionTool('mcp__verity__verity_http_request')).toBe('network');
  });

  it('leaves other tools general, including near-miss names', () => {
    for (const tool of [
      'Bash',
      'verity_send_session_message',
      'xverity_secret_run',
      'verity_secret_run_log',
    ])
      expect(classifyPermissionTool(tool)).toBe('general');
  });
});

/** A session log of `count` filler events with a permission prompt at `at` (1-based seq). */
function source(options: {
  pending: string[];
  detached?: { toolUseId: string; tool: string }[];
  count?: number;
  prompt?: { at: number; id: string; tool: string; input?: Record<string, unknown> };
  snapshot?: string;
  /** The requester's standing and levels in the project's network share folders. */
  shares?: {
    role: 'owner' | 'member' | 'none';
    folders: Record<string, 'none' | 'read-only' | 'read-write'>;
    own?: Record<string, 'read-only' | 'read-write'>;
  };
}) {
  const count = options.count ?? 5;
  const events = Array.from({ length: count }, (_, i) => {
    const seq = i + 1;
    const event: AgentEvent =
      options.prompt?.at === seq
        ? {
            t: 'permission',
            id: options.prompt.id,
            tool: options.prompt.tool,
            input: options.prompt.input ?? {},
            riskClass: 'ask',
          }
        : { t: 'text', delta: 'filler' };
    return { seq, ts: seq, event };
  });
  const getEventsBeforeSeq = vi.fn(async (_id: string, limit: number, before?: number) => {
    const older = events.filter((e) => before === undefined || e.seq < before);
    return { events: older.slice(-limit), hasMore: older.length > limit };
  });
  const getSecret = vi.fn<EventStore['safeSecrets']['getAvailable']>(async () => undefined);
  return {
    getSecret,
    store: {
      getEventsBeforeSeq,
      isActiveAdministrator: vi.fn(async () => false),
      getSession: vi.fn(async () => ({ sessionId: 's', projectId: 'p' }) as never),
      hasProjectPermission: vi.fn<EventStore['hasProjectPermission']>(async () => false),
      safeSecrets: { getAvailable: getSecret } as unknown as EventStore['safeSecrets'],
      projectSandboxes: {} as EventStore['projectSandboxes'],
      projectTeam: {} as EventStore['projectTeam'],
      networkShares: {
        projectFolder: vi.fn(async (_project: string, id: string) => {
          const accessMode = options.shares?.folders[id];
          return accessMode === undefined ? undefined : { id, accessMode, stale: false };
        }),
        members: {
          role: vi.fn(async () => options.shares?.role ?? 'none'),
          memberLevels: vi.fn(async () => new Map(Object.entries(options.shares?.own ?? {}))),
        },
      } as never,
    },
    conductor: {
      pendingPermissions: () => [
        ...options.pending,
        ...(options.detached ?? []).map((d) => d.toolUseId),
      ],
      detachedPermissionRequests: () => options.detached ?? [],
      secretApprovalSnapshot: (_sessionId: string, id: string) =>
        options.pending.includes(id) ? options.snapshot : undefined,
    },
  };
}

describe('pendingPermissionTool', () => {
  it('finds a prompt several pages back in the session log', async () => {
    const deps = source({
      pending: ['t1'],
      count: 450,
      prompt: { at: 3, id: 't1', tool: 'verity_secret_run' },
    });
    expect(await pendingPermissionTool(deps, 's', 't1')).toBe('verity_secret_run');
    expect(deps.store.getEventsBeforeSeq).toHaveBeenCalledTimes(3);
  });

  it('answers a detached prompt from the conductor without reading the log', async () => {
    const deps = source({
      pending: [],
      detached: [{ toolUseId: 'd1', tool: 'verity_http_request' }],
    });
    expect(await pendingPermissionTool(deps, 's', 'd1')).toBe('verity_http_request');
    expect(deps.store.getEventsBeforeSeq).not.toHaveBeenCalled();
  });

  it('separates a prompt the conductor does not hold from one whose event is missing', async () => {
    expect(await pendingPermissionTool(source({ pending: [] }), 's', 'gone')).toBeUndefined();
    expect(await pendingPermissionTool(source({ pending: ['t1'] }), 's', 't1')).toBeNull();
  });
});

describe('mayAllowPermission', () => {
  const editor = { localUserId: 'mara', headers: {} } as unknown as FastifyRequest;

  it('needs Code to allow a secret prompt', async () => {
    const deps = source({
      pending: ['t1'],
      prompt: { at: 2, id: 't1', tool: 'mcp__verity__verity_secret_run' },
    });
    expect(await mayAllowPermission(deps, editor, 's', 't1')).toBe(false);
    deps.store.hasProjectPermission.mockResolvedValue(true);
    expect(await mayAllowPermission(deps, editor, 's', 't1')).toBe(true);
    expect(deps.store.hasProjectPermission).toHaveBeenCalledWith('mara', 'p', 'code');
  });

  it('needs Code when an open prompt cannot be identified', async () => {
    expect(await mayAllowPermission(source({ pending: ['t1'] }), editor, 's', 't1')).toBe(false);
  });

  it.each([
    ['everyone', false, true],
    ['code', false, false],
    ['code', true, true],
    ['owner', false, true],
  ] as const)(
    'checks the bound %s rule against the answering person',
    async (usage, code, allowed) => {
      const binding = {
        storage: 'builtin',
        bindingId: 'safe-secret:safe1',
        secretId: 'safe1',
        name: 'API_KEY',
        version: 1,
      };
      const deps = source({ pending: ['t1'], snapshot: JSON.stringify({ bindings: [binding] }) });
      const owner: SafeSecretRow['owner'] =
        usage === 'owner'
          ? { kind: 'person', personId: 'mara' }
          : { kind: 'project', projectId: 'p' };
      const row: SafeSecretRow = {
        id: binding.secretId,
        projectId: 'p',
        name: binding.name,
        version: binding.version,
        owner,
        usage,
        createdBy: 'mara',
        updatedBy: 'mara',
        createdAt: new Date(0),
        updatedAt: new Date(0),
        keyId: 'key',
        nonce: 'nonce',
        ciphertext: 'sealed',
      };
      deps.getSecret.mockResolvedValue(row);
      deps.store.hasProjectPermission.mockImplementation(
        async (_user, _project, permission) =>
          permission === 'execute' || (code && permission === 'code'),
      );
      expect(await mayAllowPermission(deps, editor, 's', 't1')).toBe(allowed);
      if (usage === 'owner') {
        const anotherMember = { ...editor, localUserId: 'bob' } as FastifyRequest;
        expect(await mayAllowPermission(deps, anotherMember, 's', 't1')).toBe(false);
      }
      deps.getSecret.mockResolvedValue({ ...row, version: 2 });
      expect(await mayAllowPermission(deps, editor, 's', 't1')).toBe(false);
    },
  );

  it('lets the unpaired local operator answer a bound secret prompt', async () => {
    const binding = { storage: 'builtin', bindingId: 'b', secretId: 'x', name: 'K', version: 1 };
    const deps = source({ pending: ['t1'], snapshot: JSON.stringify({ bindings: [binding] }) });
    const operator = { localUserId: null, headers: {} } as unknown as FastifyRequest;
    // Without accounts there is nobody else to ask; release still checks the turn's person.
    expect(await mayAllowPermission(deps, operator, 's', 't1')).toBe(true);
  });

  it('leaves general prompts and linked-message approvals with execute', async () => {
    const general = source({ pending: ['t1'], prompt: { at: 2, id: 't1', tool: 'Bash' } });
    expect(await mayAllowPermission(general, editor, 's', 't1')).toBe(true);
    expect(await mayAllowPermission(source({ pending: [] }), editor, 's', 'link-1')).toBe(true);
  });

  describe('network share changes', () => {
    const card = (input: Record<string, unknown>) => ({
      pending: ['t1'],
      prompt: { at: 2, id: 't1', tool: 'mcp__verity__verity_network_shares', input },
    });

    it('needs Read & write in the folder, whatever Code says', async () => {
      const remove = card({ action: 'delete', folderId: 'f1', path: 'a.md', kind: 'file' });
      const reader = source({
        ...remove,
        shares: { role: 'member', folders: { f1: 'read-write' }, own: { f1: 'read-only' } },
      });
      reader.store.hasProjectPermission.mockResolvedValue(true);
      expect(await mayAllowPermission(reader, editor, 's', 't1')).toBe(false);
      const writer = source({
        ...remove,
        shares: { role: 'member', folders: { f1: 'read-only' }, own: { f1: 'read-write' } },
      });
      expect(await mayAllowPermission(writer, editor, 's', 't1')).toBe(true);
    });

    it('holds owners to the folder level, not to Code', async () => {
      const remove = card({ action: 'delete', folderId: 'f1', path: 'a', kind: 'folder' });
      expect(
        await mayAllowPermission(
          source({ ...remove, shares: { role: 'owner', folders: { f1: 'read-only' } } }),
          editor,
          's',
          't1',
        ),
      ).toBe(false);
      expect(
        await mayAllowPermission(
          source({ ...remove, shares: { role: 'owner', folders: { f1: 'read-write' } } }),
          editor,
          's',
          't1',
        ),
      ).toBe(true);
    });

    it('needs Read & write at the destination of a move too', async () => {
      const move = card({
        action: 'move',
        folderId: 'f1',
        toFolderId: 'f2',
        path: 'a.md',
        toPath: 'a.md',
        kind: 'file',
      });
      const shares = (f2: 'read-only' | 'read-write') => ({
        role: 'member' as const,
        folders: { f1: 'read-write' as const, f2: 'read-write' as const },
        own: { f1: 'read-write' as const, f2 },
      });
      expect(
        await mayAllowPermission(
          source({ ...move, shares: shares('read-only') }),
          editor,
          's',
          't1',
        ),
      ).toBe(false);
      expect(
        await mayAllowPermission(
          source({ ...move, shares: shares('read-write') }),
          editor,
          's',
          't1',
        ),
      ).toBe(true);
    });

    it('refuses a card whose folder is gone or whose event cannot be read', async () => {
      const gone = card({ action: 'delete', folderId: 'f9', path: 'a.md', kind: 'file' });
      expect(
        await mayAllowPermission(
          source({ ...gone, shares: { role: 'owner', folders: {} } }),
          editor,
          's',
          't1',
        ),
      ).toBe(false);
      const detached = source({
        pending: [],
        detached: [{ toolUseId: 'd1', tool: 'verity_network_shares' }],
        shares: { role: 'owner', folders: { f1: 'read-write' } },
      });
      expect(await mayAllowPermission(detached, editor, 's', 'd1')).toBe(false);
    });

    it('lets the single operator allow without accounts', async () => {
      const remove = card({ action: 'delete', folderId: 'f1', path: 'a.md', kind: 'file' });
      const operator = { localUserId: null, headers: {} } as unknown as FastifyRequest;
      expect(await mayAllowPermission(source({ ...remove }), operator, 's', 't1')).toBe(true);
    });
  });
});

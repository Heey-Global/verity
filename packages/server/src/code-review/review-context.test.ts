import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectSocketBindingName } from '../project-relay-identity.js';
import { createReviewContext, type ReviewContextDeps } from './review-context.js';

const caller = { projectId: 'p', userId: 'u', projectDefault: true, containerGeneration: 'g' };

function setup(
  over: {
    model?: string;
    relayActive?: boolean;
    worktree?: string;
    running?: boolean;
    kind?: string;
    relay?: { running: boolean; user?: string; runtime?: string } | undefined;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'review-context-'));
  for (const kind of ['claude', 'codex']) {
    const directory = join(root, 'relay', kind, projectSocketBindingName(caller));
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${kind}.sock`), '');
  }
  const clones = join(root, 'workspaces');
  const deps = {
    store: {
      getSession: async (id: string) => ({
        id,
        projectId: 'p',
        worktree: over.worktree ?? join(clones, 'team-site/.verity-sessions/s'),
        model: over.model ?? 'opus',
      }),
      getProject: async () => ({
        id: 'p',
        kind: over.kind ?? 'github',
        owner: 'team',
        repo: 'site',
        containerName: 'verity-p',
      }),
      userProviderConnections: {
        sessionConnection: async () => null,
        get: async () => undefined,
        getById: async () => undefined,
      },
      sharedOpenCode: { access: async () => undefined },
      projectSandboxes: { defaultUser: async () => 'u' },
      projectTeam: async () => undefined,
    },
    docker: {
      inspectContainer: async (name: string) => {
        if (name !== 'verity-p') {
          if (over.relay === undefined && 'relay' in over) throw new Error('no such container');
          return over.relay ?? { running: true, user: '65532:65532', runtime: 'runsc-relay' };
        }
        return {
          running: over.running ?? true,
          image: 'sandbox@sha256:1',
          runtime: 'runsc',
          memoryBytes: 1024,
          env: ['VERITY_CLAUDE_CONNECTOR_PORT=7443'],
        };
      },
    },
    repositoryFor: async () => ({
      hostName: 'GitHub',
      operations: { defaultBranch: async () => 'main', branchHead: async () => 'c'.repeat(40) },
    }),
    hostCloneRoot: clones,
    agentSeedHostDir: '/srv/verity/agent-seed',
    dataVolume: { name: 'verity-data', root },
    relayActive: () => over.relayActive ?? true,
    relayGid: 65532,
  } as unknown as ReviewContextDeps;
  return createReviewContext(deps);
}

describe('createReviewContext', () => {
  it('describes the session from the Server’s records', async () => {
    const context = await setup()('s', caller);
    if ('refusal' in context) throw new Error(context.refusal);
    expect(context).toMatchObject({
      containerWorktree: '/work/.verity-sessions/s',
      seedHostDir: '/srv/verity/agent-seed',
      clone: { kind: 'volume', volume: 'verity-data', subpath: 'workspaces/team-site' },
      base: { image: 'sandbox@sha256:1', runtime: 'runsc', memoryBytes: 1024 },
      backend: 'claude',
      sandboxContainer: 'verity-p',
      repositoryId: 'default:p',
      // The review's relay runs like the project relay, never like the sandbox.
      gateway: { relay: { user: '65532:65532', runtime: 'runsc-relay' } },
    });
    expect(context.gateway?.sockets.map(({ kind }) => kind)).toEqual(['claude', 'codex']);
    expect(context.reviewerEnv[0]).toMatch(/^VERITY_REVIEW_CLAUDE_TOKEN=/u);
    expect(await context.branchHead('main')).toBe('c'.repeat(40));
  });

  it('reviews OpenCode and Codex sessions through the Codex gateway', async () => {
    const context = await setup({ model: 'codex/gpt-5' })('s', caller);
    if ('refusal' in context) throw new Error(context.refusal);
    expect(context.backend).toBe('codex');
    expect(context.reviewerEnv[0]).toContain('127.0.0.1:7443/codex');
    expect(context.reviewerEnv[1]).toBe(
      'VERITY_REVIEW_CODEX_PLACEHOLDER=verity-codex-gateway-placeholder-v1',
    );
  });

  it('has no gateway while this process does not hold the generation’s relay', async () => {
    const context = await setup({ relayActive: false })('s', caller);
    expect('refusal' in context ? 'refused' : context.gateway).toBeUndefined();
  });

  it('runs the review relay with the default runtime where the project relay has none', async () => {
    const context = await setup({ relay: { running: true, user: '65532:65532' } })('s', caller);
    if ('refusal' in context) throw new Error(context.refusal);
    expect(context.gateway?.relay).toEqual({ user: '65532:65532' });
  });

  it('refuses a running project relay outside the socket group', async () => {
    for (const relay of [{ running: true, user: '65532:1000' }, { running: true }]) {
      const context = await setup({ relay })('s', caller);
      if ('refusal' in context) throw new Error(context.refusal);
      expect(context.gateway).toBeUndefined();
      expect(context.unavailable).toBe(
        'This server has no gateway for the reviewer in this sandbox.',
      );
    }
  });

  it('waits while the project relay is not running', async () => {
    for (const relay of [undefined, { running: false, user: '65532:65532' }]) {
      const context = await setup({ relay })('s', caller);
      if ('refusal' in context) throw new Error(context.refusal);
      expect(context.gateway).toBeUndefined();
      // A relay that is down comes back: no permanent refusal.
      expect(context.unavailable).toBeUndefined();
    }
  });

  it('refuses a worktree outside the clone and a stopped sandbox', async () => {
    expect(await setup({ worktree: '/etc' })('s', caller)).toEqual({
      refusal: 'The session worktree is outside the project clone.',
    });
    expect(await setup({ running: false })('s', caller)).toEqual({
      refusal: 'The sandbox is not running.',
    });
  });

  it('keeps the review in the sandbox of a project without a code host', async () => {
    expect(await setup({ kind: 'local' })('s', caller)).toEqual({
      refusal: 'This project has no code host to review against.',
      fallback: true,
    });
  });
});

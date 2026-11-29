import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realpathSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectRecord, SessionRecord } from '@verity/store';
import type { GitOutput } from './branches.js';
import { SessionStorage } from './session-storage.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

function fixture(options: { git?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'verity-orphans-')));
  roots.push(root);
  mkdirSync(join(root, '.verity-sessions'));
  if (options.git !== false) mkdirSync(join(root, '.git'));
  const project = { id: 'p', kind: 'github', state: 'sleeping' } as ProjectRecord;
  const worktreeList = vi.fn<GitOutput>();
  const calls: ProjectRecord[] = [];
  const withGit = <T>(project: ProjectRecord, run: (git: GitOutput) => Promise<T>) => {
    calls.push(project);
    return run(async (args) => {
      if (args.includes('worktree') && args.includes('list')) return worktreeList(args);
      throw new Error(`unexpected git ${args.join(' ')}`);
    });
  };
  const service = new SessionStorage({
    gitRoot: '/work',
    listProjects: async () => [project],
    listSessions: async () => [] as SessionRecord[],
    activity: async () => null,
    root: () => root,
    withGit,
    pr: async () => null,
    mutate: async (_projectId, _sessionId, operation) => operation(),
    continueAfterMs: 0,
  });
  service.bind(
    async (_id, run) => ({ ran: true, value: await run() }),
    () => false,
  );
  return { root, service, worktreeList, calls };
}

describe('orphan registrations', () => {
  // One registration outside the sandbox checkout made `hostGitPath` throw for
  // the whole list: the project's orphan pass, and every retirement that
  // re-reads registrations, failed with "escapes its sandbox" on every pass.
  it('ignores worktrees registered outside the sandbox and keeps the rest usable', async () => {
    const f = fixture();
    f.worktreeList.mockResolvedValue(
      [
        'worktree /work',
        'HEAD 0000000000000000000000000000000000000000',
        '',
        'worktree /home/someone/elsewhere',
        'locked',
        '',
        'worktree /work/.verity-sessions/gone',
        '',
      ].join('\0'),
    );
    await f.service.runOnce();
    const report = f.service.lastReport!;
    expect(report.blockers).toEqual([]);
    expect(report.completed).toBe(true);
    const journal = JSON.parse(
      readFileSync(join(f.root, '.git', 'verity-storage', 'orphans.json'), 'utf8'),
    ) as Record<string, number>;
    // The in-sandbox orphan starts its grace period; the foreign one is never tracked.
    expect(Object.keys(journal)).toEqual([join(f.root, '.verity-sessions', 'gone')]);
  });
  // A Documents-only local project has no Git directory. Asking Git anyway
  // reported "not a git repository" for it on every pass.
  it('skips the orphan pass of a project without a Git checkout', async () => {
    const f = fixture({ git: false });
    await f.service.runOnce();
    expect(f.calls).toEqual([]);
    expect(f.service.lastReport!.blockers).toEqual([]);
    expect(existsSync(join(f.root, '.git'))).toBe(false);
  });
});

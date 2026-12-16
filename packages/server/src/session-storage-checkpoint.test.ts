import { mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { it, expect } from 'vitest';
import type { ProjectRecord, SessionRecord } from '@verity/store';
import { SessionStorage } from './session-storage.js';

it('reaches the next project after shutdown and ignores a replaced checkpoint', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    const checkpoint = join(root, 'checkpoint');
    const seen: string[] = [];
    const start = (interrupt: boolean) => {
      const projects = ['a', 'b'].map((id) => ({ id, kind: 'github' }) as ProjectRecord);
      const service: SessionStorage = new SessionStorage({
        checkpoint,
        continueAfterMs: 0,
        root: (p) => join(root, p.id),
        listProjects: async () => projects,
        listSessions: async () =>
          projects.map(
            ({ id }) =>
              ({
                sessionId: id,
                projectId: id,
                worktree: join(root, id, '.verity-sessions', id),
              }) as SessionRecord,
          ),
        activity: async (id) => {
          seen.push(id);
          if (interrupt) void service.stop();
          return null;
        },
        withGit: async () => {
          throw new Error('unexpected Git');
        },
        mutate: async () => {
          throw new Error('unexpected mutation');
        },
        pr: async () => null,
      });
      service.bind(
        async () => ({ ran: false }),
        () => false,
      );
      return service;
    };
    const first = start(true);
    await first.runOnce();
    expect(first.lastReport?.completed).not.toBe(true);
    expect(first.lastReport?.blockers[0]?.reason).toMatch(/interrupted/);
    const second = start(false);
    await second.runOnce();
    expect(second.lastReport?.completed).toBe(true);
    expect(seen).toEqual(['a', 'b']);
    const target = join(root, 'original');
    writeFileSync(target, 'keep');
    rmSync(checkpoint);
    symlinkSync(target, checkpoint);
    const third = start(false);
    await third.runOnce();
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(third.lastReport?.blockers[0]?.reason).toMatch(/Cannot restore/);
    expect(seen).toEqual(['a', 'b', 'a', 'b']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

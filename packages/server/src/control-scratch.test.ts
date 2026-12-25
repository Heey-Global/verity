import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { formerControlScratchAbsent } from './control-scratch.js';
it('requires absence under both scratch roots and rejects aliases and unrelated paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'scratch-'));
  try {
    vi.stubEnv('TMPDIR', root);
    const legacy = join(root, 'verity-sessions'),
      current = join(root, 'sessions');
    const name = 'agent-control-12345678';
    const path = join(legacy, name);
    expect(formerControlScratchAbsent(path, current)).toBe(true);
    expect(formerControlScratchAbsent(join(root, name), current)).toBe(false);
    mkdirSync(join(current, name), { recursive: true });
    expect(formerControlScratchAbsent(path, current)).toBe(false);
    mkdirSync(legacy);
    symlinkSync('missing', join(legacy, 'agent-aaaaaaaa'));
    expect(() => formerControlScratchAbsent(join(legacy, 'agent-aaaaaaaa'), current)).toThrow(
      'worktree_invalid',
    );
    mkdirSync(path);
    expect(formerControlScratchAbsent(path, join(root, 'other'))).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

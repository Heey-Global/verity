import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { CompactIndex } from './compact-index.js';
import * as priority from './priority.js';

it.each(['spawn', 'signal'])(
  'aborts on Git process %s failure instead of isolating a checkout',
  async (fault) => {
    const root = await mkdtemp(join(tmpdir(), 'git-process-'));
    const index = new CompactIndex(root);
    const command = vi
      .spyOn(priority, 'backupCommand')
      .mockImplementation(() =>
        fault === 'spawn' ? [join(root, 'missing'), []] : ['/bin/sh', ['-c', 'kill -TERM $$']],
      );
    const failed = vi.fn();
    try {
      await expect(
        index.load(
          root,
          [
            {
              path: 'workspaces/a/.git',
              repoKey: 'a',
              projectId: 'a',
              copy: {
                directory: root,
                git: root,
                userFiles: root,
                pointers: [],
                status: 'validated',
                findings: [],
              },
            },
          ],
          new AbortController().signal,
          failed,
        ),
      ).rejects.toThrow();
      expect(failed).not.toHaveBeenCalled();
    } finally {
      command.mockRestore();
      index.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

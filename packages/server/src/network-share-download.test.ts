import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
  truncate,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { downloadToWorktree } from './network-share-download.js';
import { createFakeShare, FAKE_TARGET, type FakeShare } from './network-share-smb.test-helper.js';

// Keep the free-space reserve independent of the disk the tests run on.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const statfs = (async (path: string, options?: { bigint?: boolean }) => {
    const real = await actual.statfs(path, { bigint: true });
    return options?.bigint ? { ...real, bavail: 1n << 40n, bsize: 4096n } : real;
  }) as typeof actual.statfs;
  return { ...actual, statfs };
});

const hash = (path: string) => createReadStream(path).pipe(createHash('sha256')).toArray();

describe('network share downloads to a session workspace', () => {
  let share: FakeShare;
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'verity-download-test-'));
    share = createFakeShare();
  });
  afterEach(async () => {
    share.remove();
    await rm(workspace, { recursive: true, force: true });
  });

  it('stores a 30 MB SMB file byte for byte and returns only path and size', async () => {
    const source = join(share.root, 'episode.mp3');
    await writeFile(source, Buffer.from([0xff, 0x00, 0xc3, 0x28]));
    await truncate(source, 30_000_000);
    const client = share.client();
    const result = await downloadToWorktree(workspace, 'episode.mp3', (file) =>
      client.download(FAKE_TARGET, 'episode.mp3', file),
    );
    expect(result).toEqual({ path: 'episode.mp3', size: 30_000_000 });
    expect(await hash(join(workspace, result.path))).toEqual(await hash(source));
    expect(await readdir(workspace)).toEqual(['episode.mp3']);
  });

  it('downloads a file above 100 MB without putting bytes in the result', async () => {
    const source = join(share.root, 'large.mp3');
    await writeFile(source, Buffer.from([0xff, 0x00, 0xc3, 0x28]));
    await truncate(source, 100_000_001);
    const client = share.client();
    const result = await downloadToWorktree(workspace, 'large.mp3', (file, reserve) =>
      client.download(FAKE_TARGET, 'large.mp3', file, undefined, reserve),
    );
    expect(result).toEqual({ path: 'large.mp3', size: 100_000_001 });
    expect(await hash(join(workspace, result.path))).toEqual(await hash(source));
  });

  it('does not publish an SMB file that grows during the transfer', async () => {
    await writeFile(join(share.root, 'episode.mp3'), 'episode');
    const client = share.client([{ at: 1, growTo: 100_000_001 }]);
    let stagedSize: number | undefined;
    await expect(
      downloadToWorktree(workspace, 'episode.mp3', async (file) => {
        try {
          return await client.download(FAKE_TARGET, 'episode.mp3', file);
        } finally {
          stagedSize = (await stat(file)).size;
        }
      }),
    ).rejects.toThrow();
    expect(stagedSize).toBeLessThanOrEqual(100_000_000);
    expect(await readdir(workspace)).toEqual([]);
  });

  it('keeps incomplete SMB downloads out of the workspace', async () => {
    await writeFile(join(share.root, 'episode.mp3'), 'episode');
    const client = share.client([{ at: 2, drop: 'after' }]);
    await expect(
      downloadToWorktree(workspace, 'episode.mp3', (file) =>
        client.download(FAKE_TARGET, 'episode.mp3', file),
      ),
    ).rejects.toThrow();
    expect(await readdir(workspace)).toEqual([]);
  });

  it('cleans up an aborted download before publishing the file', async () => {
    const abort = new AbortController();
    await expect(
      downloadToWorktree(
        workspace,
        'episode.mp3',
        async (file) => {
          await writeFile(file, 'data');
          abort.abort();
          return 4;
        },
        abort.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(await readdir(workspace)).toEqual([]);
  });

  it('refuses traversal, symlinks to external directories and existing targets', async () => {
    await symlink(share.root, join(workspace, 'outside'));
    await writeFile(join(workspace, 'episode.mp3'), 'keep');
    const download = vi.fn();
    for (const path of ['episode.mp3', 'outside/new', '../new', '/new', 'dir/../new']) {
      await expect(downloadToWorktree(workspace, path, download)).rejects.toThrow('workspacePath');
    }
    expect(download).not.toHaveBeenCalled();
    expect(await readdir(share.root)).toEqual([]);
  });

  it('keeps staged bytes outside a code runner project mount', async () => {
    const project = join(workspace, 'project');
    const checkout = join(project, '.verity-sessions', 'session');
    await mkdir(checkout, { recursive: true });
    let stagedPath: string | undefined;
    await downloadToWorktree(checkout, 'episode.mp3', async (file) => {
      await writeFile(file, 'data');
      stagedPath = await readlink(file);
      expect(dirname(dirname(stagedPath))).toBe(workspace);
      expect(await readdir(project)).toEqual(['.verity-sessions']);
      return 4;
    });
    await expect(stat(stagedPath!)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readdir(checkout)).toEqual(['episode.mp3']);
  });

  it('rejects a workspace path replaced with a symlink', async () => {
    const substitute = join(workspace, 'substitute');
    await symlink(share.root, substitute);
    const download = vi.fn();
    await expect(downloadToWorktree(substitute, 'episode.mp3', download)).rejects.toThrow(
      'workspace directory',
    );
    expect(download).not.toHaveBeenCalled();
  });

  it('accepts a workspace reached through a symlinked ancestor', async () => {
    // A symlinked data volume above the sessions must not refuse every download.
    const real = join(workspace, 'real');
    await mkdir(join(real, 'session'), { recursive: true });
    await symlink(real, join(workspace, 'linked'));
    await expect(
      downloadToWorktree(join(workspace, 'linked', 'session'), 'episode.mp3', async (file) => {
        await writeFile(file, 'data');
        return 4;
      }),
    ).resolves.toEqual({ path: 'episode.mp3', size: 4 });
    expect(await readdir(join(real, 'session'))).toEqual(['episode.mp3']);
  });

  it('rejects a code runner workspace reached through a swapped .verity-sessions', async () => {
    // The agent can write inside its project mount: a symlinked .verity-sessions
    // would move both the trusted root and the staging spool to its choosing.
    const project = join(workspace, 'project');
    const decoy = join(project, 'decoy');
    await mkdir(join(decoy, 'session'), { recursive: true });
    await symlink(decoy, join(project, '.verity-sessions'));
    const download = vi.fn();
    await expect(
      downloadToWorktree(join(project, '.verity-sessions', 'session'), 'episode.mp3', download),
    ).rejects.toThrow('inside the workspace');
    expect(download).not.toHaveBeenCalled();
    expect(await readdir(decoy)).toEqual(['session']);
    expect(await readdir(join(decoy, 'session'))).toEqual([]);
  });

  it('removes staging spools a crashed server left behind, but not recent ones', async () => {
    const checkout = join(workspace, 'session');
    await mkdir(checkout);
    const stale = join(workspace, '.verity-download-stale');
    const recent = join(workspace, '.verity-download-recent');
    await mkdir(stale);
    await mkdir(recent);
    await writeFile(join(stale, 'payload'), 'old');
    const old = new Date(Date.now() - 7 * 60 * 60 * 1000);
    await utimes(stale, old, old);
    await downloadToWorktree(checkout, 'episode.mp3', async (file) => {
      await writeFile(file, 'data');
      return 4;
    });
    // The sweep runs in the background so it cannot delay the tool call.
    await vi.waitFor(async () =>
      expect(await readdir(workspace)).not.toContain('.verity-download-stale'),
    );
    expect(await readdir(workspace)).toContain('.verity-download-recent');
  });

  it('refuses a session without an absolute workspace', async () => {
    // '' would resolve to the server's working directory and publish there.
    const download = vi.fn();
    for (const worktree of ['', 'relative/session'])
      await expect(downloadToWorktree(worktree, 'episode.mp3', download)).rejects.toThrow(
        'no workspace',
      );
    expect(download).not.toHaveBeenCalled();
  });

  it('publishes a complete download in a workspace subdirectory', async () => {
    await mkdir(join(workspace, 'destination'));
    const result = await downloadToWorktree(workspace, 'destination/episode.mp3', async (file) => {
      await writeFile(file, 'audio');
      return 5;
    });
    expect(result).toEqual({ path: 'destination/episode.mp3', size: 5 });
    expect(await readFile(join(workspace, result.path), 'utf8')).toBe('audio');
  });

  it('keeps a file created at the destination during transfer', async () => {
    const target = join(workspace, 'episode.mp3');
    await expect(
      downloadToWorktree(workspace, 'episode.mp3', async (file) => {
        await writeFile(file, 'data');
        await writeFile(target, 'keep');
        return 4;
      }),
    ).rejects.toThrow('already exists');
    expect(await readdir(workspace)).toEqual(['episode.mp3']);
    expect(await hash(target)).toEqual([createHash('sha256').update('keep').digest()]);
  });
});

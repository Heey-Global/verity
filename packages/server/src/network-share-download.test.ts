import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { downloadToWorktree } from './network-share-download.js';
import { createFakeShare, FAKE_TARGET, type FakeShare } from './network-share-smb.test-helper.js';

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

  it('rejects a file above the download limit and cleans up staging', async () => {
    const source = join(share.root, 'large.mp3');
    await writeFile(source, '');
    await truncate(source, 100_000_001);
    const client = share.client();
    await expect(
      downloadToWorktree(workspace, 'large.mp3', (file) =>
        client.download(FAKE_TARGET, 'large.mp3', file),
      ),
    ).rejects.toThrow('100 MB');
    expect(await readdir(workspace)).toEqual([]);
  });

  it('does not publish an SMB file that grows during the transfer', async () => {
    await writeFile(join(share.root, 'episode.mp3'), 'episode');
    const client = share.client([{ at: 2, growTo: 100_000_001 }]);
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

  it('publishes the pinned file without deleting a replacement staging directory', async () => {
    const target = join(workspace, 'episode.mp3');
    const unrelated = join(workspace, 'unrelated');
    await mkdir(unrelated);
    await writeFile(join(unrelated, 'keep'), 'keep');
    let replaced: string | undefined;
    await downloadToWorktree(workspace, 'episode.mp3', async (file) => {
      await writeFile(file, 'data');
      replaced = dirname(await readlink(file));
      await rename(replaced, join(workspace, 'moved'));
      await rename(unrelated, replaced);
      return 4;
    });
    expect(await hash(target)).toEqual([createHash('sha256').update('data').digest()]);
    expect(await readdir(replaced!)).toEqual(['keep']);
    expect(await readdir(join(workspace, 'moved'))).toEqual([]);
  });

  it('refuses publication when the destination directory moves during transfer', async () => {
    const directory = join(workspace, 'destination');
    await mkdir(directory);
    const moved = join(share.root, 'outside');
    await expect(
      downloadToWorktree(workspace, 'destination/episode.mp3', async (file) => {
        await writeFile(file, 'data');
        await rename(directory, moved);
        return 4;
      }),
    ).rejects.toThrow('inside the workspace');
    expect(await readdir(moved)).toEqual([]);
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

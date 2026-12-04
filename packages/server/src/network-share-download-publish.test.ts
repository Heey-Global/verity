import type { execFile as ExecFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({
  beforeLink: undefined as (() => Promise<void>) | undefined,
  freeBlocks: undefined as bigint | undefined,
  /** Reports a failure after ln actually linked, as a timeout kill would. */
  failAfterLink: false,
  /** Holds each free-space check until this many calls are waiting in it. */
  statfsBarrier: undefined as { waiting: number; size: number; release?: () => void } | undefined,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const statfs = (async (path: string, options?: { bigint?: boolean }) => {
    const barrier = hooks.statfsBarrier;
    if (barrier) {
      barrier.waiting += 1;
      if (barrier.waiting >= barrier.size) barrier.release?.();
      else await new Promise<void>((resolve) => (barrier.release = resolve));
    }
    const real = await actual.statfs(path, { bigint: true });
    const result = { ...real, bavail: hooks.freeBlocks ?? 1n << 40n, bsize: 4096n };
    return options?.bigint ? result : real;
  }) as typeof actual.statfs;
  return { ...actual, statfs };
});

// Intercept the publication step so the workspace can be moved in the window
// between the final location check and linkat, which no real timing reproduces.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const execFile = ((...args: Parameters<typeof ExecFile>) => {
    const callback = args[args.length - 1] as (error: Error | null) => void;
    const run = () => (actual.execFile as (...a: unknown[]) => unknown)(...args);
    if (args[0] === 'ln' && hooks.failAfterLink) {
      hooks.failAfterLink = false;
      const [file, options] = args.slice(1) as [readonly string[], object];
      (actual.execFile as (...a: unknown[]) => unknown)('ln', file, options, () =>
        callback(Object.assign(new Error('Command failed: ln'), { killed: true })),
      );
      return;
    }
    const hook = args[0] === 'ln' ? hooks.beforeLink : undefined;
    if (hook) {
      hooks.beforeLink = undefined;
      void hook().then(run, callback);
    } else run();
  }) as typeof ExecFile;
  return { ...actual, execFile };
});

const { downloadToWorktree } = await import('./network-share-download.js');

describe('network share download publication', () => {
  let base: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'verity-download-publish-'));
  });
  afterEach(async () => {
    hooks.beforeLink = undefined;
    hooks.freeBlocks = undefined;
    hooks.failAfterLink = false;
    hooks.statfsBarrier = undefined;
    await rm(base, { recursive: true, force: true });
  });

  it('withdraws a download whose workspace moved while it was published', async () => {
    // Without the post-publication check the file stays in the moved directory
    // and the tool reports success for a path that no longer holds it.
    const workspace = join(base, 'session');
    const moved = join(base, 'moved');
    await mkdir(workspace);
    hooks.beforeLink = async () => {
      await rename(workspace, moved);
      await mkdir(workspace);
    };
    await expect(
      downloadToWorktree(workspace, 'episode.mp3', async (file) => {
        await writeFile(file, 'data');
        return 4;
      }),
    ).rejects.toThrow('inside the workspace');
    expect(await readdir(moved)).toEqual([]);
    expect(await readdir(workspace)).toEqual([]);
  });

  it('publishes normally when the workspace stays in place', async () => {
    const workspace = join(base, 'session');
    await mkdir(workspace);
    hooks.beforeLink = async () => undefined;
    await expect(
      downloadToWorktree(workspace, 'episode.mp3', async (file) => {
        await writeFile(file, 'data');
        return 4;
      }),
    ).resolves.toEqual({ path: 'episode.mp3', size: 4 });
    expect(await readdir(workspace)).toEqual(['episode.mp3']);
  });

  it('refuses to stage when the data volume is nearly full', async () => {
    // Downloads need no approval: without the reserve a looping agent fills the
    // volume every other session and project shares.
    const workspace = join(base, 'session');
    await mkdir(workspace);
    hooks.freeBlocks = 10n;
    const download = vi.fn();
    await expect(downloadToWorktree(workspace, 'episode.mp3', download)).rejects.toThrow(
      'Insufficient server disk space',
    );
    expect(download).not.toHaveBeenCalled();
    expect(await readdir(base)).toEqual(['session']);
  });

  it('counts running downloads against the reserve', async () => {
    // Parallel calls each saw the same free space before; one slot short of a
    // second full-size download must refuse the second call.
    const workspace = join(base, 'session');
    await mkdir(workspace);
    hooks.freeBlocks = BigInt(Math.ceil((2_000_000_000 + 150_000_000) / 4096));
    let release!: () => void;
    const first = downloadToWorktree(workspace, 'one.mp3', async (file) => {
      await new Promise<void>((resolve) => (release = resolve));
      await writeFile(file, 'data');
      return 4;
    });
    await vi.waitFor(() => expect(release).toBeDefined());
    try {
      await expect(downloadToWorktree(workspace, 'two.mp3', vi.fn())).rejects.toThrow(
        'Insufficient server disk space',
      );
    } finally {
      release();
      await first;
    }
    await expect(first).resolves.toEqual({ path: 'one.mp3', size: 4 });
  });

  it('counts downloads started together against the reserve', async () => {
    // Both calls passing their free-space check before either claims a slot
    // lets parallel calls share one reserve.
    const workspace = join(base, 'session');
    await mkdir(workspace);
    hooks.freeBlocks = BigInt(Math.ceil((2_000_000_000 + 150_000_000) / 4096));
    hooks.statfsBarrier = { waiting: 0, size: 2 };
    const write = async (file: string) => {
      await writeFile(file, 'data');
      return 4;
    };
    const results = await Promise.allSettled([
      downloadToWorktree(workspace, 'one.mp3', write),
      downloadToWorktree(workspace, 'two.mp3', write),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results).toContainEqual({
      status: 'rejected',
      reason: expect.objectContaining({
        message: expect.stringContaining('Insufficient server disk space'),
      }),
    });
  });

  it('reports success when ln fails after it already linked our file', async () => {
    // Reading our own published inode as "already exists" makes the agent retry
    // into the same error for a file that did arrive.
    const workspace = join(base, 'session');
    await mkdir(workspace);
    hooks.failAfterLink = true;
    await expect(
      downloadToWorktree(workspace, 'episode.mp3', async (file) => {
        await writeFile(file, 'data');
        return 4;
      }),
    ).resolves.toEqual({ path: 'episode.mp3', size: 4 });
    expect(await readdir(workspace)).toEqual(['episode.mp3']);
  });

  it('finishes a download before the MCP proxy abandons the tool call', async () => {
    // A transfer outliving the proxy is reported to the agent as failed while
    // the file still lands; its retry then hits "already exists".
    // One probe plus one transfer is the whole path: network share operations
    // never retry, and a paused sign-in refuses at once instead of waiting.
    const { DEFAULT_TIMEOUT_MS, DOWNLOAD_TIMEOUT_MS } = await import('./network-share-smb.js');
    const { INTERNAL_MCP_TIMEOUT_MS } = await import('./self-update/managed-gateway.js');
    const { LINK_TIMEOUT_MS } = await import('./network-share-download.js');
    // A margin for the grant re-check, staging and the gateway itself.
    const overhead = 15_000;
    expect(DEFAULT_TIMEOUT_MS + DOWNLOAD_TIMEOUT_MS + LINK_TIMEOUT_MS + overhead).toBeLessThan(
      INTERNAL_MCP_TIMEOUT_MS,
    );
  });
});

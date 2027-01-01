import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  externalPageResources,
  showPreviewRequestSchema,
  showSessionPreview,
  type ShowPreviewDeps,
} from './preview-tool.js';

let worktree: string;
const show = vi.fn(async (input: object) => ({ id: 'preview-1', updatedAt: new Date(), ...input }));
const status = vi.fn(async () => ({ id: 'server-1', instance: null }));
const deps = (): ShowPreviewDeps => ({
  eventStore: {
    getSession: async () => ({ worktree }),
    sessionPreviews: { show },
  } as never,
  managedDevServerManager: { status } as never,
});

beforeEach(async () => {
  vi.clearAllMocks();
  worktree = await mkdtemp(join(tmpdir(), 'preview-tool-'));
  await mkdir(join(worktree, 'out/site'), { recursive: true });
  await mkdir(join(worktree, '.cache'));
  await writeFile(join(worktree, 'out/report.html'), '<h1>Report</h1><script>let a=1</script>');
  await writeFile(join(worktree, 'out/site/index.html'), '<script src="app.js"></script>');
  await writeFile(join(worktree, '.cache/page.html'), '<h1>x</h1>');
});
afterEach(async () => rm(worktree, { recursive: true, force: true }));

const call = (request: object) => showSessionPreview(deps(), 's1', request);

describe('showing a preview', () => {
  it('records a page, a folder, a website, an API and a helper', async () => {
    await expect(call({ name: 'Report', file: './out/report.html' })).resolves.toMatchObject({
      shown: true,
      preview: { id: 'preview-1', name: 'Report', kind: 'page' },
    });
    await call({ name: 'Site', folder: 'out/site/' });
    await call({ name: 'Shop', server: 'Shop' });
    await call({ name: 'Shop API', server: 'API', api: true, startPage: '/docs' });
    const helper = await call({ name: 'API', server: 'API', helper: true });
    expect(helper).not.toHaveProperty('shown');
    expect(show.mock.calls.map(([entry]) => entry)).toMatchObject([
      { kind: 'page', path: 'out/report.html', startPage: '/' },
      { kind: 'folder', path: 'out/site' },
      { kind: 'website', serverId: 'server-1', startPage: '/' },
      { kind: 'api', startPage: '/docs' },
      { kind: 'helper' },
    ]);
  });

  it.each([
    [{ file: 'out/missing.html' }, /does not exist/u],
    [{ file: 'out/site/index.html' }, /loads app\.js/u],
    [{ file: '../outside.html' }, /stay in it/u],
    [{ file: '/etc/page.html' }, /relative/u],
    [{ file: '.cache/page.html' }, /hidden folder/u],
    [{ folder: 'out' }, /no index\.html/u],
    [{ folder: 'nowhere' }, /does not exist/u],
  ])('tells the agent what is wrong with %j', async (source, message) => {
    await expect(call({ name: 'X', ...source })).rejects.toThrow(message);
    expect(show).not.toHaveBeenCalled();
  });

  it('refuses links that lead out of the worktree', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'preview-outside-'));
    await writeFile(join(outside, 'index.html'), 'secret');
    await symlink(outside, join(worktree, 'linked'));
    await symlink(join(outside, 'index.html'), join(worktree, 'linked.html'));
    await expect(call({ name: 'X', folder: 'linked' })).rejects.toThrow('does not exist');
    await expect(call({ name: 'X', file: 'linked.html' })).rejects.toThrow('does not exist');
    await rm(outside, { recursive: true });
  });

  it.each(['//evil.example', 'https://evil.example', '/\\evil.example', 'docs', '/a b'])(
    'does not accept %s as a start page',
    (startPage) => {
      expect(
        showPreviewRequestSchema.safeParse({ name: 'X', server: 'X', startPage }).success,
      ).toBe(false);
    },
  );

  it('needs exactly one source', () => {
    for (const request of [{}, { file: 'a.html', folder: 'a' }, { file: 'a.html', api: true }])
      expect(showPreviewRequestSchema.safeParse({ name: 'X', ...request }).success).toBe(false);
  });
});

it('finds what a single page would have to load, and nothing it may keep', () => {
  expect(
    externalPageResources(
      `<link rel="stylesheet" href="a.css"><script src='https://cdn.example/x.js'></script>
       <img src=photo.png><style>@import "b.css";</style>`,
    ).sort(),
  ).toEqual(['a.css', 'b.css', 'https://cdn.example/x.js', 'photo.png']);
  expect(
    externalPageResources(
      '<link rel="canonical" href="https://x.example"><img src="data:image/png;base64,AA"><a href="https://x.example">x</a><script>const s = 1</script>',
    ),
  ).toEqual([]);
});

import { link, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readWikiPage } from './wiki-page-reader.js';

let dataRoot: string;
beforeEach(async () => {
  dataRoot = await mkdtemp(join(tmpdir(), 'wiki-reader-'));
  await mkdir(join(dataRoot, 'knowledge/p/insights'), { recursive: true });
});
afterEach(async () => {
  await rm(dataRoot, { recursive: true, force: true });
});
const read = (path: string, extra = {}) =>
  readWikiPage(dataRoot, 'p', { operation: 'read_wiki_page', path, ...extra });

it('returns text in bounded pages and lists relevant directories', async () => {
  const text = 'a'.repeat(40_000) + 'second page';
  await writeFile(join(dataRoot, 'knowledge/p/insights/index.md'), text);
  const first = await read('insights/index.md');
  expect(first).toMatchObject({
    text: 'a'.repeat(40_000),
    nextOffset: 40_000,
    textLength: text.length,
  });
  const last = await read('insights/index.md', { offset: first.nextOffset });
  expect(last).toMatchObject({ text: 'second page' });
  expect(last).not.toHaveProperty('nextOffset');
  expect(await read('insights', { list: true })).toMatchObject({
    entries: [{ name: 'index.md', kind: 'file' }],
    truncated: false,
  });
});

it('reads shared and extracted source text without exposing another project', async () => {
  await mkdir(join(dataRoot, 'knowledge/shared/.text/sources'), { recursive: true });
  await writeFile(join(dataRoot, 'knowledge/shared/.text/sources/source.pdf.md'), 'shared source');
  expect(await read('shared/.text/sources/source.pdf.md')).toMatchObject({ text: 'shared source' });
  for (const path of [
    '../other/insights/a.md',
    'shared/../p/insights/index.md',
    '/insights/index.md',
    'overview.md',
    'insights/.private',
    'sources/../../other',
    'insights/a\\b',
  ])
    await expect(read(path)).rejects.toThrow();
});

// A source can contain links created outside the agent. Neither the final file nor
// an intermediate directory may redirect this tool into another project's data.
it('refuses symlink files and directories and omits links from listings', async () => {
  await mkdir(join(dataRoot, 'knowledge/other/insights'), { recursive: true });
  await writeFile(join(dataRoot, 'knowledge/other/insights/private.md'), 'private');
  await symlink(
    join(dataRoot, 'knowledge/other/insights/private.md'),
    join(dataRoot, 'knowledge/p/insights/link.md'),
  );
  await symlink(
    join(dataRoot, 'knowledge/other/insights'),
    join(dataRoot, 'knowledge/p/insights/linked'),
  );
  await expect(read('insights/link.md')).rejects.toThrow();
  await expect(read('insights/linked/private.md')).rejects.toThrow();
  await expect(read('insights/linked', { list: true })).rejects.toThrow();
  expect(await read('insights', { list: true })).toMatchObject({ entries: [] });
});

it('refuses binary files and oversized text', async () => {
  await writeFile(join(dataRoot, 'knowledge/p/insights/binary.md'), Buffer.from([0, 255]));
  await expect(read('insights/binary.md')).rejects.toThrow('not text');
  await writeFile(join(dataRoot, 'knowledge/p/insights/large.md'), 'x'.repeat(4_000_001));
  await expect(read('insights/large.md')).rejects.toThrow('limit');
});

const beforeOpen = vi.hoisted(() => ({
  run: undefined as ((path: unknown) => Promise<void>) | undefined,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  const open: typeof fs.open = async (...args) => {
    await beforeOpen.run?.(args[0]);
    return fs.open(...args);
  };
  return { ...fs, open };
});

it('reads from the pinned working-copy directory after its path is replaced', async () => {
  const wiki = join(dataRoot, 'wiki');
  const page = join(wiki, 'folder');
  const foreign = join(dataRoot, 'foreign');
  await mkdir(page, { recursive: true });
  await mkdir(foreign);
  await writeFile(join(page, 'index.md'), 'Own Wiki');
  await writeFile(join(foreign, 'index.md'), 'Foreign file');
  const readWorkingCopy = (path: string) =>
    readWikiPage(dataRoot, 'p', { operation: 'read_wiki_working_copy', path }, wiki);
  await link(join(foreign, 'index.md'), join(wiki, 'hardlink.md'));
  await expect(readWorkingCopy('hardlink.md')).rejects.toThrow('unsafe document link');
  let replaced = false;
  beforeOpen.run = async (path) => {
    if (typeof path !== 'string' || !path.endsWith('/index.md')) return;
    replaced = true;
    await rename(page, join(wiki, 'old-folder'));
    await symlink(foreign, page);
  };
  try {
    expect(await readWorkingCopy('folder/index.md')).toMatchObject({ text: 'Own Wiki' });
    expect(replaced).toBe(true);
  } finally {
    beforeOpen.run = undefined;
  }
  await expect(readWorkingCopy('folder/index.md')).rejects.toThrow();
});

it('accepts a configured workspace root alias and rejects aliases below it', async () => {
  const root = join(dataRoot, 'workspaces');
  const alias = join(dataRoot, 'configured');
  await mkdir(join(root, 'wiki'), { recursive: true });
  await writeFile(join(root, 'wiki', 'index.md'), 'Wiki content');
  await writeFile(join(root, 'wiki', 'bad\\name.md'), 'Unreadable name');
  await symlink(root, alias);
  await symlink(join(root, 'wiki'), join(root, 'redirect'));
  const request = { operation: 'read_wiki_working_copy', path: 'index.md' } as const;
  expect(await readWikiPage(dataRoot, 'p', request, join(alias, 'wiki'), alias)).toMatchObject({
    text: 'Wiki content',
  });
  expect(
    await readWikiPage(
      dataRoot,
      'p',
      { ...request, path: '.', list: true },
      join(alias, 'wiki'),
      alias,
    ),
  ).toMatchObject({ entries: [{ name: 'index.md', kind: 'file' }] });
  await expect(
    readWikiPage(dataRoot, 'p', request, join(alias, 'redirect'), alias),
  ).rejects.toThrow();
});

it('omits entries beyond the working-copy path limit', async () => {
  const wiki = join(dataRoot, 'wiki');
  const dir = `${'a'.repeat(250)}/${'b'.repeat(250)}`;
  await mkdir(join(wiki, dir), { recursive: true });
  await writeFile(join(wiki, dir, '1234567.md'), 'At the limit');
  await writeFile(join(wiki, dir, '12345678.md'), 'Beyond the limit');
  expect(
    await readWikiPage(
      dataRoot,
      'p',
      { operation: 'read_wiki_working_copy', path: dir, list: true },
      wiki,
    ),
  ).toMatchObject({ entries: [{ name: '1234567.md', kind: 'file' }] });
});

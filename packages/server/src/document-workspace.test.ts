import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  readdir,
  symlink,
  open,
  appendFile,
  truncate,
  stat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DocumentWorkspace, MAX_WIKI_BINARY_BYTES } from './document-workspace.js';
import { sessionFileHistory } from './session-file-history.js';
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'documents-'));
  roots.push(root);
  const documents = join(root, 'knowledge', 'insights');
  await mkdir(documents, { recursive: true });
  const a = new DocumentWorkspace(documents, join(root, 'a'), join(root, 'state-a'));
  const b = new DocumentWorkspace(documents, join(root, 'b'), join(root, 'state-b'));
  return { root, documents, a, b };
}
it('publishes independent files from parallel views and refreshes unchanged files', async () => {
  const { documents, a, b } = await fixture();
  await writeFile(join(documents, 'offer.md'), 'base');
  await Promise.all([a.prepare(), b.prepare()]);
  await writeFile(join(a.view, 'offer.md'), 'a');
  await writeFile(join(b.view, 'other.md'), 'b');
  await Promise.all([a.publish(), b.publish()]);
  await b.prepare();
  expect(await readFile(join(b.view, 'offer.md'), 'utf8')).toBe('a');
  expect(await readFile(join(documents, 'other.md'), 'utf8')).toBe('b');
  expect((await sessionFileHistory(documents, 'offer.md')).versions).toHaveLength(1);
});
it('retains both concurrent binary edits and does not duplicate conflicts on retry', async () => {
  const { documents, a, b } = await fixture();
  await writeFile(join(documents, 'offer.bin'), Buffer.from([0, 1]));
  await Promise.all([a.prepare(), b.prepare()]);
  await writeFile(join(a.view, 'offer.bin'), Buffer.from([0, 2]));
  await writeFile(join(b.view, 'offer.bin'), Buffer.from([0, 3]));
  await a.publish();
  const result = await b.publish();
  expect(result.conflicts).toHaveLength(1);
  expect(await readFile(join(documents, 'offer.bin'))).toEqual(Buffer.from([0, 2]));
  expect(
    await readFile(join(documents, result.conflicts[0]!, '..', 'proposed', 'offer.bin')),
  ).toEqual(Buffer.from([0, 3]));
  // Handed over once: the proposed bytes live in the conflict record and the
  // working copy shows the current version, so a retry reports nothing new.
  expect(await readFile(join(b.view, 'offer.bin'))).toEqual(Buffer.from([0, 2]));
  expect((await b.publish()).conflicts).toEqual([]);
  expect(await readdir(join(documents, 'Conflicts'))).toHaveLength(1);
});
it('reports a conflict once and does not bring it back after it was resolved', async () => {
  const { documents, a, b } = await fixture();
  await writeFile(join(documents, 'page.md'), 'base');
  await Promise.all([a.prepare(), b.prepare()]);
  await writeFile(join(a.view, 'page.md'), 'a');
  await writeFile(join(b.view, 'page.md'), 'b');
  await a.publish();
  expect((await b.publish()).conflicts).toHaveLength(1);
  // Resolved in the app: the record is removed from the Wiki.
  await rm(join(documents, 'Conflicts'), { recursive: true });
  for (let turn = 0; turn < 3; turn++) {
    await b.prepare();
    expect((await b.publish()).conflicts).toEqual([]);
  }
  await expect(readdir(join(documents, 'Conflicts'))).rejects.toThrow();
  expect(await readFile(join(documents, 'page.md'), 'utf8')).toBe('a');
});
it('never publishes over decision or conflict records and puts them back', async () => {
  // A working copy holds the decisions like every Wiki file. An agent editing
  // one by hand would silently rewrite a confirmed decision for everyone.
  const { documents, a } = await fixture();
  await mkdir(join(documents, 'decisions'), { recursive: true });
  await writeFile(join(documents, 'decisions', 'd1.md'), 'confirmed');
  await a.prepare();
  await writeFile(join(a.view, 'decisions', 'd1.md'), 'rewritten');
  await writeFile(join(a.view, 'decisions', 'd2.md'), 'invented');
  await mkdir(join(a.view, 'Conflicts', 'x'), { recursive: true });
  await writeFile(join(a.view, 'Conflicts', 'x', 'conflict.json'), '{}');
  await writeFile(join(a.view, 'page.md'), 'ordinary');
  const result = await a.publish();
  expect(result.restored.sort()).toEqual([
    'Conflicts/x/conflict.json',
    'decisions/d1.md',
    'decisions/d2.md',
  ]);
  expect(result.changed).toEqual(['page.md']);
  expect(await readFile(join(documents, 'decisions', 'd1.md'), 'utf8')).toBe('confirmed');
  await expect(readFile(join(documents, 'decisions', 'd2.md'))).rejects.toThrow();
  await expect(readdir(join(documents, 'Conflicts'))).rejects.toThrow();
  expect(await readFile(join(a.view, 'decisions', 'd1.md'), 'utf8')).toBe('confirmed');
  await expect(readFile(join(a.view, 'decisions', 'd2.md'))).rejects.toThrow();
  // Put back once; the next turn has nothing left to restore.
  expect((await a.publish()).restored).toEqual([]);
});
it('keeps large images and binaries out of the Wiki without losing them', async () => {
  // Every session copies the Wiki: one rendered screen set would grow each copy.
  const { documents, a } = await fixture();
  const large = Buffer.alloc(MAX_WIKI_BINARY_BYTES + 1, 7);
  await writeFile(join(documents, 'old.png'), Buffer.from([1, 2, 3]));
  await a.prepare();
  await writeFile(join(a.view, 'screen.png'), large);
  await writeFile(join(a.view, 'old.png'), large);
  await writeFile(join(a.view, 'dump.dat'), Buffer.concat([Buffer.from([0]), large]));
  // Large text and small images still publish.
  await writeFile(join(a.view, 'notes.md'), 'x'.repeat(MAX_WIKI_BINARY_BYTES + 1));
  await writeFile(join(a.view, 'icon.png'), Buffer.from([9, 9]));
  const result = await a.publish();
  expect(result.binaries.sort()).toEqual(['dump.dat', 'old.png', 'screen.png']);
  expect(result.changed.sort()).toEqual(['icon.png', 'notes.md']);
  await expect(readFile(join(documents, 'screen.png'))).rejects.toThrow();
  expect(await readFile(join(documents, 'old.png'))).toEqual(Buffer.from([1, 2, 3]));
  // The working copy keeps them until they are imported into Sources or deleted,
  // and names each version once rather than after every turn.
  expect(await readFile(join(a.view, 'screen.png'))).toEqual(large);
  expect((await a.publish()).binaries).toEqual([]);
  await writeFile(join(a.view, 'screen.png'), Buffer.alloc(MAX_WIKI_BINARY_BYTES + 2, 8));
  expect((await a.publish()).binaries).toEqual(['screen.png']);
  await rm(join(a.view, 'screen.png'));
  await rm(join(a.view, 'dump.dat'));
  await writeFile(join(a.view, 'old.png'), Buffer.from([1, 2, 3]));
  expect((await a.publish()).binaries).toEqual([]);
  // Gone and back: named again.
  await writeFile(join(a.view, 'dump.dat'), Buffer.concat([Buffer.from([0]), large]));
  expect((await a.publish()).binaries).toEqual(['dump.dat']);
});
it('publishes log entries that append and turns a rewrite of the log into a conflict', async () => {
  const { documents, a } = await fixture();
  await writeFile(join(documents, 'log.md'), '# Log\n\n## [2026-12-01] chat | First\n');
  await a.prepare();
  await appendFile(join(a.view, 'log.md'), '\n## [2026-12-18] chat | Second\n');
  expect((await a.publish()).changed).toEqual(['log.md']);
  await writeFile(join(a.view, 'log.md'), '# Log\n\n## [2026-12-18] chat | Only this\n');
  const result = await a.publish();
  expect(result.changed).toEqual([]);
  expect(result.conflicts).toHaveLength(1);
  expect(await readFile(join(documents, 'log.md'), 'utf8')).toContain('First');
  expect(await readFile(join(a.view, 'log.md'), 'utf8')).toContain('Second');
});
it('preserves a deletion proposal when another writer edited the file', async () => {
  const { documents, a } = await fixture();
  await writeFile(join(documents, 'file'), 'base');
  await a.prepare();
  await rm(join(a.view, 'file'));
  await writeFile(join(documents, 'file'), 'editor');
  const result = await a.publish();
  expect(JSON.parse(await readFile(join(documents, result.conflicts[0]!), 'utf8')).deletion).toBe(
    true,
  );
  expect(await readFile(join(documents, 'file'), 'utf8')).toBe('editor');
});
it('deletes and renames without Git while retaining previous content', async () => {
  const { documents, a } = await fixture();
  await writeFile(join(documents, 'old'), 'base');
  await a.prepare();
  await rm(join(a.view, 'old'));
  await writeFile(join(a.view, 'new'), 'base');
  await a.publish();
  expect(await readFile(join(documents, 'new'), 'utf8')).toBe('base');
  await expect(readFile(join(documents, 'old'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await sessionFileHistory(documents, 'old')).versions).toHaveLength(1);
});
it('reconciles publication completed before a journal was cleared', async () => {
  const { a } = await fixture();
  await a.prepare();
  await writeFile(join(a.view, 'new'), 'content');
  await a.publish();
  const state = JSON.parse(await readFile(join(a.stateRoot, 'state.json'), 'utf8'));
  await writeFile(
    join(a.stateRoot, 'intent.json'),
    JSON.stringify({ path: 'new', before: null, after: state.files.new }),
  );
  await a.prepare();
  expect((await a.publish()).changed).toEqual([]);
});
it('skips agent symlinks without touching their targets', async () => {
  const { root, documents, a } = await fixture();
  await a.prepare();
  await writeFile(join(root, 'outside'), 'safe');
  await symlink(join(root, 'outside'), join(a.view, 'escape'));
  await a.prepare();
  expect((await a.publish()).changed).toEqual([]);
  expect(a.warning).toContain('escape');
  expect(a.warning).toContain('code working directory');
  expect(await readFile(join(root, 'outside'), 'utf8')).toBe('safe');
  expect(await readdir(documents)).toEqual([]);
});
it('retains late writes through a descriptor detached by refresh', async () => {
  const { documents, a, b } = await fixture();
  await writeFile(join(documents, 'note.md'), 'base');
  await Promise.all([a.prepare(), b.prepare()]);
  const { open } = await import('node:fs/promises');
  const writer = await open(join(a.view, 'note.md'), 'r+');
  try {
    await writeFile(join(b.view, 'note.md'), 'canonical');
    await b.publish();
    await a.prepare();
    await writer.truncate(0);
    await writer.writeFile('late writer');
    expect(await readFile(join(a.view, 'note.md'), 'utf8')).toBe('canonical');
    const records = await readdir(join(a.view, '.verity-file-history'));
    const retained = await Promise.all(
      records.map((record) =>
        readFile(join(a.view, '.verity-file-history', record, 'original'), 'utf8'),
      ),
    );
    expect(retained).toContain('late writer');
  } finally {
    await writer.close();
  }
});
it('retains independently created files and file-directory collisions', async () => {
  const { documents, a, b } = await fixture();
  await Promise.all([a.prepare(), b.prepare()]);
  await writeFile(join(a.view, 'new.md'), 'first');
  await writeFile(join(b.view, 'new.md'), 'second');
  await mkdir(join(a.view, 'folder'));
  await writeFile(join(a.view, 'folder', 'nested.md'), 'nested');
  await writeFile(join(b.view, 'folder'), 'file');
  await a.publish();
  const result = await b.publish();
  expect(result.conflicts).toHaveLength(2);
  expect(await readFile(join(documents, 'new.md'), 'utf8')).toBe('first');
  expect(await readFile(join(documents, 'folder', 'nested.md'), 'utf8')).toBe('nested');
});
it('transfers outstanding edits idempotently without overwriting destination edits', async () => {
  const { documents, a, b } = await fixture();
  await writeFile(join(documents, 'note.md'), 'base');
  await Promise.all([a.prepare(), b.prepare()]);
  await writeFile(join(a.view, 'note.md'), 'draft');
  await a.transferPending(b, 'Transferred');
  await a.transferPending(b, 'Transferred');
  await writeFile(join(b.view, 'Transferred', 'note.md'), 'destination edit');
  await expect(a.transferPending(b, 'Transferred')).rejects.toThrow('already changed');
  expect(await readFile(join(b.view, 'Transferred', 'note.md'), 'utf8')).toBe('destination edit');
  expect(await readFile(join(a.view, 'note.md'), 'utf8')).toBe('draft');
});

it.each(['file-to-directory', 'directory-to-file'] as const)(
  'retains both trees and permits repeated preparation after a %s replacement',
  async (transition) => {
    const { documents, a } = await fixture();
    const directoryFirst = transition === 'directory-to-file';
    if (directoryFirst) await mkdir(join(documents, 'entry'));
    const original = directoryFirst ? 'entry/note.md' : 'entry';
    await writeFile(join(documents, original), 'original');
    await a.prepare();
    await rm(join(documents, 'entry'), { recursive: true });
    if (!directoryFirst) await mkdir(join(documents, 'entry'));
    const replacement = directoryFirst ? 'entry' : 'entry/note.md';
    await writeFile(join(documents, replacement), 'replacement');
    await a.prepare();
    await a.prepare();
    expect(await readFile(join(a.view, original), 'utf8')).toBe('original');
    expect(await readFile(join(documents, replacement), 'utf8')).toBe('replacement');
    await writeFile(join(a.view, original), 'local edit');
    expect((await a.publish()).conflicts).toHaveLength(1);
  },
);
it('bounds a snapshot read even when the file grows after stat', async () => {
  const { documents, a } = await fixture();
  const path = join(documents, 'growing.md');
  await writeFile(path, 'base');
  const handle = await open(path, 'r');
  const prototype = Object.getPrototypeOf(handle) as typeof handle;
  await handle.close();
  // The spy forwards the actual FileHandle receiver with apply below.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalRead = prototype.read;
  let grew = false;
  const reads: number[] = [];
  const spy = vi.spyOn(prototype, 'read').mockImplementation(async function (
    this: typeof handle,
    ...args: Parameters<typeof handle.read>
  ) {
    if (!grew) {
      grew = true;
      await appendFile(path, Buffer.alloc(1024 * 1024));
    }
    if (!Buffer.isBuffer(args[0])) throw new Error('Expected a bounded buffer read');
    reads.push(args[0].length);
    return originalRead.apply(this, args);
  });
  try {
    await a.prepare();
    expect(a.warning).toContain('growing.md');
    expect(reads).toEqual([5]);
  } finally {
    spy.mockRestore();
  }
});

it.each(['path', 'ancestor'] as const)(
  'recovers a pending publication when its canonical %s changes type',
  async (collision) => {
    const { documents, a } = await fixture();
    const path = collision === 'path' ? 'entry' : 'entry/note.md';
    if (collision === 'ancestor') await mkdir(join(documents, 'entry'));
    await writeFile(join(documents, path), 'base');
    await a.prepare();
    await writeFile(join(a.view, path), 'pending edit');
    const state = JSON.parse(await readFile(join(a.stateRoot, 'state.json'), 'utf8'));
    await writeFile(
      join(a.stateRoot, 'intent.json'),
      JSON.stringify({
        path,
        before: state.files[path],
        after: 'interrupted-publication',
      }),
    );
    await rm(join(documents, 'entry'), { recursive: true });
    if (collision === 'path') await mkdir(join(documents, 'entry'));
    const competingPath = collision === 'path' ? 'entry/competing.md' : 'entry';
    await writeFile(join(documents, competingPath), 'other writer');
    await a.prepare();
    const publication = await a.publish();
    expect(publication.conflicts).toHaveLength(1);
    expect(await readFile(join(a.view, path), 'utf8')).toBe('pending edit');
    expect(await readFile(join(documents, competingPath), 'utf8')).toBe('other writer');
    await expect(readFile(join(a.stateRoot, 'intent.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  },
);

it('retains an oversized local edit without deleting its base or blocking other files', async () => {
  const { documents, a } = await fixture();
  await writeFile(join(documents, 'large.bin'), 'base');
  await a.prepare();
  await truncate(join(a.view, 'large.bin'), 65 * 1024 * 1024);
  await writeFile(join(a.view, 'note.md'), 'publish me');
  await a.prepare();
  const result = await a.publish();
  expect(result.changed).toEqual(['note.md']);
  expect(await readFile(join(documents, 'large.bin'), 'utf8')).toBe('base');
  expect((await stat(join(a.view, 'large.bin'))).size).toBe(65 * 1024 * 1024);
  expect(await a.hasPendingChanges()).toBe(true);
});
it('skips oversized canonical files during refresh, recovery and publication', async () => {
  const { documents, a, b } = await fixture();
  await writeFile(join(documents, 'large.bin'), 'base');
  await a.prepare();
  await writeFile(join(a.view, 'large.bin'), 'local edit');
  const state = JSON.parse(await readFile(join(a.stateRoot, 'state.json'), 'utf8'));
  await writeFile(
    join(a.stateRoot, 'intent.json'),
    JSON.stringify({ path: 'large.bin', before: state.files['large.bin'], after: 'interrupted' }),
  );
  await truncate(join(documents, 'large.bin'), 65 * 1024 * 1024);
  await writeFile(join(documents, 'note.md'), 'canonical');
  await Promise.all([a.prepare(), b.prepare()]);
  expect(await readFile(join(b.view, 'note.md'), 'utf8')).toBe('canonical');
  await writeFile(join(a.view, 'note.md'), 'updated');
  expect((await a.publish()).changed).toEqual(['note.md']);
  expect((await stat(join(documents, 'large.bin'))).size).toBe(65 * 1024 * 1024);
  expect(await readFile(join(a.view, 'large.bin'), 'utf8')).toBe('local edit');
});

it.each(['file-to-directory', 'directory-to-file'] as const)(
  'publishes other changes and preserves proposals after a local %s replacement',
  async (transition) => {
    const { documents, a, b } = await fixture();
    const directoryFirst = transition === 'directory-to-file';
    if (directoryFirst) await mkdir(join(documents, 'entry'));
    const original = directoryFirst ? 'entry/note.md' : 'entry';
    await writeFile(join(documents, original), 'base');
    await Promise.all([a.prepare(), b.prepare()]);
    await rm(join(a.view, 'entry'), { recursive: true });
    if (!directoryFirst) await mkdir(join(a.view, 'entry'));
    const replacement = directoryFirst ? 'entry' : 'entry/note.md';
    await writeFile(join(a.view, replacement), 'replacement');
    await writeFile(join(a.view, 'other.md'), 'independent');
    await a.transferPending(b, 'Transferred');
    expect(await readFile(join(b.view, 'Transferred', replacement), 'utf8')).toBe('replacement');
    const result = await a.publish();
    expect(result.changed).toContain('other.md');
    expect(await readFile(join(documents, 'other.md'), 'utf8')).toBe('independent');
    expect(await readFile(join(a.view, replacement), 'utf8')).toBe('replacement');
    if (directoryFirst) {
      expect(result.conflicts).toHaveLength(1);
      const proposal = join(documents, result.conflicts[0]!, '..', 'proposed', 'entry');
      expect(await readFile(proposal, 'utf8')).toBe('replacement');
    } else {
      expect(await readFile(join(documents, replacement), 'utf8')).toBe('replacement');
    }
  },
);

it('keeps canonical files when a tracked view directory becomes a symlink', async () => {
  const { root, documents, a } = await fixture();
  await mkdir(join(documents, 'folder'));
  await writeFile(join(documents, 'folder', 'note.md'), 'keep');
  await a.prepare();
  await rm(join(a.view, 'folder'), { recursive: true });
  await symlink(root, join(a.view, 'folder'));
  await writeFile(join(a.view, 'other.md'), 'publish');
  await a.prepare();
  expect((await a.publish()).changed).toEqual(['other.md']);
  expect(await readFile(join(documents, 'folder', 'note.md'), 'utf8')).toBe('keep');
  expect(await a.hasPendingChanges()).toBe(false);
});
it('ignores dependency and build directories without deleting previously synced files', async () => {
  const { root, documents, a } = await fixture();
  await a.prepare();
  await mkdir(join(a.view, 'feasibility', 'node_modules', '.bin'), { recursive: true });
  await symlink(root, join(a.view, 'feasibility', 'node_modules', '.bin', 'esbuild'));
  await writeFile(join(a.view, 'note.md'), 'safe');
  await a.prepare();
  expect((await a.publish()).changed).toEqual(['note.md']);
  expect(a.warning).toContain('node_modules');
  expect(await readdir(documents)).toEqual(['note.md']);
});
it('skips a canonical symlink without blocking other document refreshes', async () => {
  const { root, documents, a } = await fixture();
  await a.prepare();
  await symlink(root, join(documents, 'folder'));
  await writeFile(join(documents, 'note.md'), 'refresh');
  await a.prepare();
  expect(await readFile(join(a.view, 'note.md'), 'utf8')).toBe('refresh');
  expect(a.warning).toContain('folder');
});
it('does not replace a new canonical descendant beneath a skipped local symlink', async () => {
  const { root, documents, a } = await fixture();
  await a.prepare();
  await symlink(root, join(a.view, 'folder'));
  await mkdir(join(documents, 'folder'));
  await writeFile(join(documents, 'folder', 'new.md'), 'keep');
  await a.prepare();
  await a.publish();
  expect(await readFile(join(documents, 'folder', 'new.md'), 'utf8')).toBe('keep');
});

it('does not publish deletion for a dependency path from an earlier sync state', async () => {
  const { documents, a } = await fixture();
  await a.prepare();
  await mkdir(join(documents, 'node_modules'), { recursive: true });
  await writeFile(join(documents, 'node_modules', 'previous.md'), 'keep');
  const statePath = join(a.stateRoot, 'state.json');
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  state.files['node_modules/previous.md'] = createHash('sha256').update('keep').digest('hex');
  await writeFile(statePath, JSON.stringify(state));
  await a.prepare();
  expect((await a.publish()).changed).toEqual([]);
  expect(await readFile(join(documents, 'node_modules', 'previous.md'), 'utf8')).toBe('keep');
});

it('distinguishes generated caches from unsafe entries while publishing regular documents', async () => {
  const { root, documents, a } = await fixture();
  await a.prepare();
  await mkdir(join(a.view, '__pycache__'));
  await writeFile(join(a.view, '__pycache__', 'module.pyc'), 'generated');
  await symlink(root, join(a.view, 'unsafe-link'));
  await mkdir(join(a.view, '.venv'));
  await writeFile(join(a.view, 'note.md'), 'publish');
  await a.prepare();
  expect(a.excludedEntries).toEqual(
    expect.arrayContaining([
      { path: '__pycache__', reason: 'generated' },
      { path: '.venv', reason: 'generated' },
      { path: 'unsafe-link', reason: 'unsupported' },
    ]),
  );
  // Only runtime caches leave the notice; a misplaced environment still shows.
  expect(a.warning).toContain('.venv');
  expect(a.warning).toContain('unsafe-link');
  expect(a.warning).not.toContain('__pycache__');
  expect((await a.publish()).changed).toEqual(['note.md']);
  expect(await readdir(documents)).toEqual(['note.md']);
  expect(await readFile(join(a.view, '__pycache__', 'module.pyc'), 'utf8')).toBe('generated');
});

it('raises no notice when a script run only left Python caches beside it', async () => {
  const { documents, a } = await fixture();
  await a.prepare();
  await mkdir(join(a.view, 'mockups', '_src', '__pycache__'), { recursive: true });
  await writeFile(join(a.view, 'mockups', '_src', '__pycache__', 'viz.cpython-313.pyc'), 'x');
  await writeFile(join(a.view, 'note.md'), 'publish');
  await a.prepare();
  // Still excluded and reported to the file routes, just not as a session notice.
  expect(a.excludedEntries).toEqual([{ path: 'mockups/_src/__pycache__', reason: 'generated' }]);
  expect(a.warning).toBeUndefined();
  expect((await a.publish()).changed).toEqual(['note.md']);
  expect(await readdir(documents)).toEqual(['note.md']);
});
it('keeps the log entries of two writers that each only appended', async () => {
  // A proposal applied in the app appends to the log while a session appends
  // its own entry: both are additions, and neither may be lost to a conflict.
  const { documents, a, b } = await fixture();
  await writeFile(join(documents, 'log.md'), '# Log\n\n## [2026-12-01] chat | First\n');
  await Promise.all([a.prepare(), b.prepare()]);
  await appendFile(join(a.view, 'log.md'), '\n## [2026-12-18] chat | From a\n');
  await appendFile(join(b.view, 'log.md'), '\n## [2026-12-18] chat | From b\n');
  await a.publish();
  const result = await b.publish();
  expect(result.conflicts).toEqual([]);
  const log = await readFile(join(documents, 'log.md'), 'utf8');
  expect(log.indexOf('First')).toBeLessThan(log.indexOf('From a'));
  expect(log.indexOf('From a')).toBeLessThan(log.indexOf('From b'));
  expect(await readFile(join(b.view, 'log.md'), 'utf8')).toBe(log);
  expect((await b.publish()).changed).toEqual([]);
});
it('puts back a decision path that collides with a folder in the working copy', async () => {
  const { documents, a } = await fixture();
  await mkdir(join(documents, 'decisions', 'd1.md'), { recursive: true });
  await a.prepare();
  await rm(join(a.view, 'decisions', 'd1.md'), { recursive: true, force: true });
  await mkdir(join(a.view, 'decisions'), { recursive: true });
  await writeFile(join(a.view, 'decisions', 'd1.md'), 'invented');
  const result = await a.publish();
  expect(result.conflicts).toEqual([]);
  expect(result.restored).toEqual(['decisions/d1.md']);
  await expect(readdir(join(documents, 'Conflicts'))).rejects.toThrow();
});
it('merges a long log without hashing it once per line', async () => {
  // The merge holds the Wiki's lock; it must stay linear in the log's length.
  const { documents, a, b } = await fixture();
  const history = Array.from({ length: 20_000 }, (_, i) => `## [2026-01-01] chat | ${i}\n`).join(
    '',
  );
  await writeFile(join(documents, 'log.md'), history);
  await Promise.all([a.prepare(), b.prepare()]);
  await appendFile(join(a.view, 'log.md'), '## [2026-12-18] chat | a\n');
  await appendFile(join(b.view, 'log.md'), '## [2026-12-18] chat | b\n');
  await a.publish();
  const started = Date.now();
  expect((await b.publish()).conflicts).toEqual([]);
  expect(Date.now() - started).toBeLessThan(2_000);
  expect(
    (await readFile(join(documents, 'log.md'), 'utf8')).endsWith('| a\n## [2026-12-18] chat | b\n'),
  ).toBe(true);
});
it('merges appends to a log that did not end with a line end', async () => {
  const { documents, a, b } = await fixture();
  await writeFile(join(documents, 'log.md'), '# Log');
  await Promise.all([a.prepare(), b.prepare()]);
  await appendFile(join(a.view, 'log.md'), '\n## a\n');
  await appendFile(join(b.view, 'log.md'), '\n## b\n');
  await a.publish();
  expect((await b.publish()).conflicts).toEqual([]);
  expect(await readFile(join(documents, 'log.md'), 'utf8')).toBe('# Log\n## a\n\n## b\n');
});
it('keeps merged log entries on lines of their own', async () => {
  const { documents, a, b } = await fixture();
  await writeFile(join(documents, 'log.md'), '# Log\n');
  await Promise.all([a.prepare(), b.prepare()]);
  await appendFile(join(a.view, 'log.md'), '## a');
  await appendFile(join(b.view, 'log.md'), '## b\n');
  await a.publish();
  expect((await b.publish()).conflicts).toEqual([]);
  expect(await readFile(join(documents, 'log.md'), 'utf8')).toBe('# Log\n## a\n## b\n');
});

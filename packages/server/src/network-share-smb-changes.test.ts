import {
  mkdirSync,
  readdirSync,
  renameSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { NetworkShareError, contentVersion } from './network-share-smb.js';
import { FAKE_TARGET, createFakeShare, type FakeShare } from './network-share-smb.test-helper.js';

const original = Buffer.from('original text\n');

// The commands of a file delete, in order: 1 allinfo, 2 rename the file aside,
// 3 get the moved file, 4 del it. A restore renames it back.
const MOVE_ASIDE = 2;
const DOWNLOAD = 3;
const REMOVE = 4;

let fake: FakeShare;

beforeEach(() => {
  fake = createFakeShare();
  writeFileSync(join(fake.root, 'notes.md'), original);
  mkdirSync(join(fake.root, 'Reviews'));
  writeFileSync(join(fake.root, 'Reviews', 'q1.md'), 'q1\n');
  mkdirSync(join(fake.root, 'Empty'));
});

afterEach(() => {
  fake.remove();
});

async function code(work: Promise<unknown>): Promise<string> {
  const error = await work.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(NetworkShareError);
  return (error as NetworkShareError).code;
}

/** The untouched share without one entry. */
const without = (name: string) =>
  Object.fromEntries(Object.entries(untouched).filter(([key]) => key !== name));

const untouched = {
  'notes.md': 'original text\n',
  Reviews: '/',
  'Reviews/q1.md': 'q1\n',
  Empty: '/',
};

// A delete must never take a version the agent did not read, and when it is
// cut short the file's bytes stay on the share, with the agent told where.
describe('deleting a file on a share', () => {
  const remove = (
    plan = [] as Parameters<FakeShare['client']>[0],
    version = contentVersion(original),
  ) => fake.client(plan).deleteFile(FAKE_TARGET, 'notes.md', version);

  it('deletes the version that was read and leaves nothing behind', async () => {
    await remove();
    expect(fake.entries()).toEqual(without('notes.md'));
  });

  it('puts the file back when its content changed since it was read', async () => {
    expect(await code(remove([], contentVersion(Buffer.from('older'))))).toBe('conflict');
    expect(fake.entries()).toEqual(untouched);
  });

  it('puts the file back when the connection drops before the delete', async () => {
    expect(await code(remove([{ at: REMOVE, drop: 'before' }]))).toBe('unreachable');
    expect(fake.entries()).toEqual(untouched);
  });

  // A connection that drops after the delete took effect must not turn a done
  // delete into an error the agent would retry.
  it('reports a delete as done when only the answer to it was lost', async () => {
    await remove([{ at: REMOVE, drop: 'after' }]);
    expect(fake.entries()).toEqual(without('notes.md'));
  });

  it('says the original may be hidden when the share drops during the delete', async () => {
    expect(await code(remove([{ at: REMOVE, drop: 'before', stayDown: true }]))).toBe(
      'interrupted',
    );
    expect(fake.entries()).toEqual({ ...without('notes.md'), old: 'original text\n' });
  });

  it('keeps a file created meanwhile and the original under a hidden name', async () => {
    const error = await code(
      remove(
        [{ at: DOWNLOAD, create: 'notes.md', content: 'theirs\n' }],
        contentVersion(Buffer.from('older')),
      ),
    );
    expect(error).toBe('restore_failed');
    expect(fake.entries()).toEqual({
      ...untouched,
      'notes.md': 'theirs\n',
      old: 'original text\n',
    });
  });

  it('says the original may be hidden when the share stays out of reach', async () => {
    expect(await code(remove([{ at: MOVE_ASIDE, drop: 'after', stayDown: true }]))).toBe(
      'interrupted',
    );
    expect(fake.entries()).toEqual({ ...without('notes.md'), old: 'original text\n' });
  });

  // The hidden copy keeps the file's name; a long name in a script of several
  // bytes per character must still fit the NAS's 255-byte limit.
  it('handles names close to the length limit', async () => {
    const long = `${'議'.repeat(80)}.md`;
    writeFileSync(join(fake.root, long), original);
    await fake.client().deleteFile(FAKE_TARGET, long, contentVersion(original));
    expect(fake.entries()).toEqual(untouched);
  });

  it('refuses a folder', async () => {
    expect(
      await code(fake.client().deleteFile(FAKE_TARGET, 'Reviews', contentVersion(original))),
    ).toBe('not_a_file');
    expect(fake.entries()).toEqual(untouched);
  });
});

describe('folders and names on a share', () => {
  it('creates a folder but never over an existing name', async () => {
    await fake.client().createFolder(FAKE_TARGET, 'Reviews/2026');
    expect(fake.entries()['Reviews/2026']).toBe('/');
    expect(await code(fake.client().createFolder(FAKE_TARGET, 'notes.md'))).toBe('already_exists');
  });

  it('deletes only empty folders', async () => {
    await fake.client().deleteFolder(FAKE_TARGET, 'Empty');
    expect(await code(fake.client().deleteFolder(FAKE_TARGET, 'Reviews'))).toBe('not_empty');
    expect(await code(fake.client().deleteFolder(FAKE_TARGET, 'notes.md'))).toBe('not_a_folder');
    expect(fake.entries()).toEqual(without('Empty'));
  });

  it('moves a folder with its contents and never replaces a name', async () => {
    await fake.client().rename(FAKE_TARGET, 'folder', 'Reviews', 'Empty/Reviews');
    expect(fake.entries()['Empty/Reviews/q1.md']).toBe('q1\n');
    expect(
      await code(fake.client().rename(FAKE_TARGET, 'file', 'notes.md', 'Empty/Reviews/q1.md')),
    ).toBe('already_exists');
    expect(fake.entries()['notes.md']).toBe('original text\n');
  });

  // The card named a file or a folder; whatever else sits at the path now must
  // not be moved under that approval.
  it('refuses an item of another kind than the one approved', async () => {
    expect(await code(fake.client().rename(FAKE_TARGET, 'folder', 'notes.md', 'x.md'))).toBe(
      'not_a_folder',
    );
    expect(await code(fake.client().rename(FAKE_TARGET, 'file', 'Reviews', 'Old'))).toBe(
      'not_a_file',
    );
    expect(fake.entries()).toEqual(untouched);
  });
});

describe('metadata-based deletion', () => {
  it('deletes files above the content read limit', async () => {
    truncateSync(join(fake.root, 'notes.md'), 11_000_000);
    const client = fake.client();
    const info = await client.stat(FAKE_TARGET, 'notes.md');
    expect(info).toMatchObject({ kind: 'file', size: 11_000_000 });
    const approved = await client.inspectDeleteFile(FAKE_TARGET, 'notes.md', info.version);
    await client.deleteVerifiedFile(FAKE_TARGET, 'notes.md', approved, async () => {});
    expect(fake.entries()).toEqual(without('notes.md'));
  });

  it('refuses to inspect or delete a tree on a share without an explicit no-link policy', async () => {
    const client = fake.client([], JSON.stringify([[FAKE_TARGET.host, 445, 'another-share']]));
    expect(await code(client.inspectDeleteTree(FAKE_TARGET, 'Reviews'))).toBe('access_denied');
    expect(await code(client.deleteTree(FAKE_TARGET, 'Reviews', 'old-approval'))).toBe(
      'access_denied',
    );
    expect(fake.entries()).toEqual(untouched);
  });

  it('validates paths against the original tree when the staging name is longer', async () => {
    const tail = 'a'.repeat(196);
    const parent = ['Reviews', ...Array<string>(4).fill(tail)].join('/');
    mkdirSync(join(fake.root, parent), { recursive: true });
    const child = 'b'.repeat(1024 - parent.length - 1);
    writeFileSync(join(fake.root, parent, child), 'x');
    const client = fake.client();
    const tree = await client.inspectDeleteTree(FAKE_TARGET, 'Reviews');
    expect(tree).toMatchObject({ files: 2, folders: 4 });
    await client.deleteTree(FAKE_TARGET, 'Reviews', tree.digest);
    expect(fake.entries()).toEqual({ 'notes.md': 'original text\n', Empty: '/' });
  });

  it('refuses to delete from a directory with an unparseable entry', async () => {
    const client = fake.client();
    const tree = await client.inspectDeleteTree(FAKE_TARGET, 'Reviews');
    writeFileSync(join(fake.root, 'Reviews', 'line\nbreak'), 'untouched');
    await expect(client.inspectDeleteTree(FAKE_TARGET, 'Reviews')).rejects.toThrow(
      'could not parse',
    );
    await expect(client.deleteTree(FAKE_TARGET, 'Reviews', tree.digest)).rejects.toThrow(
      'could not parse',
    );
    expect(fake.entries()).toEqual({ ...untouched, 'Reviews/line\nbreak': 'untouched' });
  });

  it('removes nested and hidden contents from the approved folder only', async () => {
    const client = fake.client();
    mkdirSync(join(fake.root, 'Reviews', 'Nested'));
    writeFileSync(join(fake.root, 'Reviews', 'Nested', '.hidden'), 'secret');
    const tree = await client.inspectDeleteTree(FAKE_TARGET, 'Reviews');
    expect(tree).toMatchObject({ files: 2, folders: 1, bytes: 9 });
    await client.deleteTree(FAKE_TARGET, 'Reviews', tree.digest);
    expect(fake.entries()).toEqual({ 'notes.md': 'original text\n', Empty: '/' });
  });

  it('restores the remaining folder and reports a partial delete if authority ends', async () => {
    const client = fake.client();
    const tree = await client.inspectDeleteTree(FAKE_TARGET, 'Reviews');
    let checks = 0;
    await expect(
      client.deleteTree(FAKE_TARGET, 'Reviews', tree.digest, undefined, async () => {
        if (++checks === 4) throw new Error('Turn ended after the first removal');
      }),
    ).rejects.toThrow('after confirming 1 removals');
    expect(fake.entries()).toEqual(without('Reviews/q1.md'));
  });

  it('does not delete a folder that replaced the approved one before its removal', async () => {
    const client = fake.client();
    const tree = await client.inspectDeleteTree(FAKE_TARGET, 'Reviews');
    let checks = 0;
    let replaced = '';
    await expect(
      client.deleteTree(FAKE_TARGET, 'Reviews', tree.digest, undefined, async () => {
        // Fourth check: the approved file is gone, the staged folder is next.
        if (++checks !== 4) return;
        const staged = readdirSync(fake.root).find((name) => name.endsWith('.old'))!;
        replaced = join(fake.root, staged);
        renameSync(replaced, join(fake.root, 'Moved'));
        await new Promise((resolve) => setTimeout(resolve, 1100));
        mkdirSync(replaced);
      }),
    ).rejects.toThrow('after confirming 1 removals');
    // The replacement survives; recovery puts it back under the original name.
    expect(fake.entries()).toEqual({ ...without('Reviews/q1.md'), Moved: '/' });
  });

  it('rejects a same-size edit with an unchanged write timestamp', async () => {
    const client = fake.client();
    const item = join(fake.root, 'Reviews', 'q1.md');
    const timestamp = new Date('2026-01-01T00:00:00Z');
    utimesSync(item, timestamp, timestamp);
    const tree = await client.inspectDeleteTree(FAKE_TARGET, 'Reviews');
    writeFileSync(item, 'q2\n');
    utimesSync(item, timestamp, timestamp);
    expect(await code(client.deleteTree(FAKE_TARGET, 'Reviews', tree.digest))).toBe('conflict');
    expect(fake.entries()).toEqual({ ...untouched, 'Reviews/q1.md': 'q2\n' });
  });

  it('does not stage the tree after the request loses authority', async () => {
    const client = fake.client();
    const tree = await client.inspectDeleteTree(FAKE_TARGET, 'Reviews');
    const transport = new AbortController();
    await expect(
      client.deleteTree(FAKE_TARGET, 'Reviews', tree.digest, transport.signal, async () => {
        transport.abort(new Error('Turn ended'));
      }),
    ).rejects.toThrow('Turn ended');
    expect(fake.entries()).toEqual(untouched);
  });

  it('refuses to delete an updated tree under the old approval', async () => {
    const client = fake.client();
    const tree = await client.inspectDeleteTree(FAKE_TARGET, 'Reviews');
    writeFileSync(join(fake.root, 'Reviews', 'q1.md'), 'updated');
    expect(await code(client.deleteTree(FAKE_TARGET, 'Reviews', tree.digest))).toBe('conflict');
    expect(fake.entries()).toEqual({ ...untouched, 'Reviews/q1.md': 'updated' });
  });
});

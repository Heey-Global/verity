import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { DocumentWorkspace } from './document-workspace.js';
import { sessionFileHistory } from './session-file-history.js';
import { WikiConflicts } from './wiki-conflicts.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A real conflict, made the way publication makes one: two sessions edit one page. */
async function conflicted(proposed: string | null = 'from the session') {
  const root = await mkdtemp(join(tmpdir(), 'wiki-conflicts-'));
  roots.push(root);
  const wiki = join(root, 'insights');
  await mkdir(join(wiki, 'topics'), { recursive: true });
  await writeFile(join(wiki, 'topics', 'page.md'), 'base');
  const a = new DocumentWorkspace(wiki, join(root, 'views', 'code-sessionA'), join(root, 'a'));
  const b = new DocumentWorkspace(wiki, join(root, 'views', 'code-sessionB'), join(root, 'b'));
  await Promise.all([a.prepare(), b.prepare()]);
  await writeFile(join(a.view, 'topics', 'page.md'), 'from the Wiki');
  await a.publish();
  if (proposed === null) await rm(join(b.view, 'topics', 'page.md'));
  else await writeFile(join(b.view, 'topics', 'page.md'), proposed);
  const [record] = (await b.publish()).conflicts;
  const id = record!.split('/')[1]!;
  return { root, wiki, b, id, conflicts: new WikiConflicts(async () => root) };
}

describe('Wiki edit conflicts', () => {
  it('shows both versions and the session that proposed one', async () => {
    const { conflicts, id } = await conflicted();
    const conflict = await conflicts.get('p', id);
    expect(conflict).toMatchObject({
      path: 'topics/page.md',
      current: { content: 'from the Wiki' },
      proposed: 'from the session',
      deletion: false,
      binary: false,
      sessionId: 'sessionB',
    });
  });

  it('uses the proposed version and keeps the replaced one in the page history', async () => {
    const { conflicts, id, wiki, b } = await conflicted();
    const { current } = await conflicts.get('p', id);
    await conflicts.resolve('p', id, 'proposed', current!.version);
    expect(await readFile(join(wiki, 'topics', 'page.md'), 'utf8')).toBe('from the session');
    const history = await sessionFileHistory(join(wiki, 'topics'), 'page.md');
    expect(history.versions?.length).toBeGreaterThan(0);
    await expect(readdir(join(wiki, 'Conflicts'))).rejects.toThrow();
    // The session that proposed it sees the page next turn and reports nothing new.
    await b.prepare();
    expect((await b.publish()).conflicts).toEqual([]);
    await expect(readdir(join(wiki, 'Conflicts'))).rejects.toThrow();
  });

  it('keeps the current version and still keeps the proposed text in the history', async () => {
    const { conflicts, id, wiki } = await conflicted();
    const { current } = await conflicts.get('p', id);
    const before =
      (await sessionFileHistory(join(wiki, 'topics'), 'page.md')).versions?.length ?? 0;
    await conflicts.resolve('p', id, 'current', current!.version);
    expect(await readFile(join(wiki, 'topics', 'page.md'), 'utf8')).toBe('from the Wiki');
    expect((await sessionFileHistory(join(wiki, 'topics'), 'page.md')).versions).toHaveLength(
      before + 1,
    );
    await expect(conflicts.get('p', id)).rejects.toMatchObject({ status: 404 });
  });

  it('refuses when the page changed after the conflict was opened', async () => {
    const { conflicts, id, wiki } = await conflicted();
    const { current } = await conflicts.get('p', id);
    await writeFile(join(wiki, 'topics', 'page.md'), 'edited meanwhile');
    await expect(conflicts.resolve('p', id, 'proposed', current!.version)).rejects.toMatchObject({
      status: 409,
    });
    expect(await readFile(join(wiki, 'topics', 'page.md'), 'utf8')).toBe('edited meanwhile');
    expect(await readdir(join(wiki, 'Conflicts'))).toEqual([id]);
  });

  it('deletes the page for a proposed deletion, keeping it in the history', async () => {
    const { conflicts, id, wiki } = await conflicted(null);
    const conflict = await conflicts.get('p', id);
    expect(conflict.deletion).toBe(true);
    await conflicts.resolve('p', id, 'proposed', conflict.current!.version);
    await expect(readFile(join(wiki, 'topics', 'page.md'))).rejects.toThrow();
    expect(
      (await sessionFileHistory(join(wiki, 'topics'), 'page.md')).versions?.length ?? 0,
    ).toBeGreaterThan(0);
  });

  it('keeps the page for a proposed deletion when asked, and clears the record', async () => {
    const { conflicts, id, wiki } = await conflicted(null);
    const conflict = await conflicts.get('p', id);
    await conflicts.resolve('p', id, 'current', conflict.current!.version);
    expect(await readFile(join(wiki, 'topics', 'page.md'), 'utf8')).toBe('from the Wiki');
    await expect(readdir(join(wiki, 'Conflicts'))).rejects.toThrow();
  });

  it('treats text that does not survive UTF-8 as binary instead of saving it changed', async () => {
    const { conflicts, id, wiki } = await conflicted();
    const proposed = join(wiki, 'Conflicts', id, 'proposed', 'page.md');
    await writeFile(proposed, Buffer.from('caf\xe9 au lait', 'latin1'));
    const conflict = await conflicts.get('p', id);
    expect(conflict.binary).toBe(true);
    await expect(
      conflicts.resolve('p', id, 'proposed', conflict.current!.version),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('clears a deletion conflict whose page is already gone', async () => {
    const { conflicts, id, wiki } = await conflicted(null);
    await rm(join(wiki, 'topics', 'page.md'));
    await conflicts.resolve('p', id, 'proposed', null);
    await expect(readdir(join(wiki, 'Conflicts'))).rejects.toThrow();
  });

  it('refuses ids that are not conflict records', async () => {
    const { conflicts } = await conflicted();
    await expect(conflicts.get('p', '../decisions')).rejects.toMatchObject({ status: 404 });
    await expect(conflicts.get('p', '0'.repeat(24))).rejects.toMatchObject({ status: 404 });
  });

  it('refuses both choices when the proposed version is missing, keeping the record', async () => {
    // Discarding the record would drop the only copy of the other version.
    const { conflicts, id, wiki } = await conflicted();
    const { current } = await conflicts.get('p', id);
    await rm(join(wiki, 'Conflicts', id, 'proposed'), { recursive: true });
    for (const keep of ['current', 'proposed'] as const)
      await expect(conflicts.resolve('p', id, keep, current!.version)).rejects.toMatchObject({
        status: 422,
      });
    expect(await readdir(join(wiki, 'Conflicts'))).toEqual([id]);
  });

  it('keeps a binary page out of the app instead of keeping a mangled copy', async () => {
    // A deletion proposal carries no bytes of its own; the page being binary
    // must still keep it from being "kept in the history" as text and deleted.
    const { conflicts, id, wiki } = await conflicted(null);
    await writeFile(join(wiki, 'topics', 'page.md'), Buffer.from([0, 255, 0, 254]));
    const conflict = await conflicts.get('p', id);
    expect(conflict).toMatchObject({ binary: true, deletion: true, current: { content: '' } });
    await expect(
      conflicts.resolve('p', id, 'proposed', conflict.current!.version),
    ).rejects.toMatchObject({ status: 422 });
    expect(await readFile(join(wiki, 'topics', 'page.md'))).toEqual(Buffer.from([0, 255, 0, 254]));
  });

  it('refuses instead of dropping a version when the page folder is gone', async () => {
    const { conflicts, id, wiki } = await conflicted();
    await rm(join(wiki, 'topics'), { recursive: true });
    await expect(conflicts.resolve('p', id, 'current', null)).rejects.toMatchObject({
      status: 409,
    });
    expect(await readdir(join(wiki, 'Conflicts'))).toEqual([id]);
  });
});

describe('conflict routes', () => {
  it('answer nothing for a deleted project', async () => {
    const { registerWikiProposalRoutes } = await import('./wiki-proposal-routes.js');
    const Fastify = (await import('fastify')).default;
    const { conflicts, id } = await conflicted();
    const app = Fastify();
    registerWikiProposalRoutes(app, {} as never, async () => false, {
      conflicts,
      maintenance: async () => ({
        lastRunAt: null,
        open: 0,
        waitingReason: null,
        waitingSince: null,
      }),
    });
    for (const request of [
      { method: 'GET' as const, url: `/projects/p/knowledge/conflicts/${id}` },
      {
        method: 'POST' as const,
        url: `/projects/p/knowledge/conflicts/${id}/resolve`,
        payload: { keep: 'current', version: null },
      },
      { method: 'GET' as const, url: '/projects/p/knowledge/maintenance' },
    ])
      expect((await app.inject(request)).statusCode).toBe(404);
    await app.close();
  });
});

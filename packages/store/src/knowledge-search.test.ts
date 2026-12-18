// The knowledge index is rebuilt from files, so what matters is that a replaced
// file loses its old text, that one scope never answers for another, and that a
// deleted project takes its rows with it.
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  for (const id of ['p', 'q'])
    await ctx.store.createProject({
      id,
      owner: 'team',
      repo: id,
      containerName: id,
      state: 'active',
    });
});

const page = (text: string) => [{ title: 'Pairing', kind: 'wiki' as const, text }];

it('finds the current text of a file and forgets the replaced one', async () => {
  const index = ctx.store.knowledgeSearch;
  await index.replaceFile({
    scope: 'p',
    projectId: 'p',
    path: 'insights/pairing.md',
    fingerprint: '1',
    chunks: page('Devices pair with a QR code.'),
  });
  await index.replaceFile({
    scope: 'p',
    projectId: 'p',
    path: 'insights/pairing.md',
    fingerprint: '2',
    chunks: page('Devices pair with an installation key.'),
  });
  expect(await index.search({ scopes: ['p'], query: 'QR', limit: 5 })).toEqual([]);
  const [hit] = await index.search({ scopes: ['p'], query: 'installation key', limit: 5 });
  expect(hit).toMatchObject({ scope: 'p', path: 'insights/pairing.md', kind: 'wiki' });
  expect(hit!.excerpt).toContain('installation');
  expect(await index.fingerprints('p')).toEqual(new Map([['insights/pairing.md', '2']]));
});

it('answers only from the scopes asked for, one hit per file', async () => {
  const index = ctx.store.knowledgeSearch;
  await index.replaceFile({
    scope: 'p',
    projectId: 'p',
    path: 'insights/a.md',
    fingerprint: '1',
    chunks: [...page('backup excluded'), ...page('backup schedule nightly')],
  });
  await index.replaceFile({
    scope: 'q',
    projectId: 'q',
    path: 'insights/b.md',
    fingerprint: '1',
    chunks: page('backup secret plan'),
  });
  const hits = await index.search({ scopes: ['p'], query: 'backup', limit: 5 });
  expect(hits.map((hit) => `${hit.scope}:${hit.path}`)).toEqual(['p:insights/a.md']);
});

it('drops removed files and the rows of a deleted project', async () => {
  const index = ctx.store.knowledgeSearch;
  await index.replaceFile({
    scope: 'p',
    projectId: 'p',
    path: 'insights/a.md',
    fingerprint: '1',
    chunks: page('alpha'),
  });
  await index.removeFiles('p', ['insights/a.md']);
  expect(await index.search({ scopes: ['p'], query: 'alpha', limit: 5 })).toEqual([]);
  await index.replaceFile({
    scope: 'q',
    projectId: 'q',
    path: 'insights/b.md',
    fingerprint: '1',
    chunks: page('beta'),
  });
  await ctx.db.deleteFrom('projects').where('id', '=', 'q').execute();
  expect(await index.fingerprints('q')).toEqual(new Map());
});

it('quotes passages word for word, short and long, without adding highlight markup', async () => {
  const index = ctx.store.knowledgeSearch;
  const short = 'Use <b>bold</b> for the walrus label.';
  const long = `${'Filler sentence about nothing. '.repeat(40)}The walrus ships on Friday.`;
  for (const [path, text] of [
    ['insights/short.md', short],
    ['insights/long.md', long],
  ] as const)
    await index.replaceFile({
      scope: 'p',
      projectId: 'p',
      path,
      fingerprint: '1',
      chunks: page(text),
    });
  const hits = await index.search({ scopes: ['p'], query: 'walrus', limit: 5 });
  expect(hits.find((hit) => hit.path === 'insights/short.md')?.excerpt).toBe(short);
  const excerpt = hits.find((hit) => hit.path === 'insights/long.md')?.excerpt ?? '';
  expect(excerpt).toContain('The walrus ships on Friday');
  expect(excerpt).not.toContain('<b>');
});

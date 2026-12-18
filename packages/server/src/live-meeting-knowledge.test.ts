import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { KnowledgeSearchIndex } from './knowledge-search.js';
import { meetingKnowledgeExcerpts, meetingKnowledgeQuery } from './live-meeting-knowledge.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  for (const id of ['first', 'other'])
    await ctx.store.createProject({
      id,
      owner: 'team',
      repo: id,
      containerName: id,
      state: 'active',
    });
});

it('compares the talk with the bound project only and ignores links out of it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'meeting-knowledge-'));
  try {
    const first = join(root, 'knowledge', 'first', 'insights');
    const other = join(root, 'knowledge', 'other', 'insights');
    await mkdir(first, { recursive: true });
    await mkdir(other, { recursive: true });
    await writeFile(join(first, 'plan.md'), 'The delivery date is Tuesday.');
    await writeFile(join(other, 'private.md'), 'The delivery date is Friday.');
    await symlink(join(other, 'private.md'), join(first, 'linked.md'));
    await symlink(other, join(root, 'knowledge', 'first', 'sources'));
    const index = new KnowledgeSearchIndex(ctx.store, root);
    const excerpts = await meetingKnowledgeExcerpts(index, 'first', 'Is the delivery date Friday?');
    expect(excerpts).toEqual([{ path: 'insights/plan.md', text: 'The delivery date is Tuesday.' }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('searches for any recent word, not all of them', () => {
  expect(meetingKnowledgeQuery('Is the delivery date Friday? That will do.')).toBe(
    'delivery or date or friday',
  );
  expect(meetingKnowledgeQuery('ok, ja')).toBe('');
});

// The index is only useful when it says what the files say now. The silent
// failures: a page published a moment ago not found, a superseded decision
// answered as the current one, an edit conflict quoted as knowledge.
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { recordProjectDecision } from './knowledge-decisions.js';
import { knowledgeExtractionPath } from './knowledge-file-ingest.js';
import { projectKnowledgeDir, sharedKnowledgeDir } from './knowledge-folder.js';
import { knowledgeChunks, knowledgeLink, KnowledgeSearchIndex } from './knowledge-search.js';

let ctx: TestDb;
let dataRoot: string;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.store.createProject({
    id: 'p',
    owner: 'team',
    repo: 'p',
    containerName: 'p',
    state: 'active',
  });
  dataRoot = await mkdtemp(join(tmpdir(), 'knowledge-search-'));
});
afterEach(async () => {
  await rm(dataRoot, { recursive: true, force: true });
});

async function put(root: string, path: string, text: string) {
  await mkdir(join(root, path, '..'), { recursive: true });
  await writeFile(join(root, path), text);
}

it('finds a page on the first search after it was written, and not after it was removed', async () => {
  const index = new KnowledgeSearchIndex(ctx.store, dataRoot);
  const root = projectKnowledgeDir(dataRoot, 'p');
  await put(root, 'insights/pairing.md', '# Pairing\n\nDevices pair with a QR code.');
  const search = () =>
    index.search({ projectIds: ['p'], includeShared: false, query: 'installation key', limit: 5 });
  expect(await search()).toEqual([]);
  await put(root, 'insights/pairing.md', '# Pairing\n\nDevices pair with an installation key.');
  expect(await search()).toEqual([
    expect.objectContaining({ projectId: 'p', path: 'insights/pairing.md', title: 'Pairing' }),
  ]);
  await rm(join(root, 'insights/pairing.md'));
  expect(await search()).toEqual([]);
});

it('never returns edit conflicts or private file history', async () => {
  const index = new KnowledgeSearchIndex(ctx.store, dataRoot);
  const root = projectKnowledgeDir(dataRoot, 'p');
  await put(root, 'insights/Conflicts/c1/proposed/page.md', 'quarantine zebra');
  await put(root, 'insights/.verity-file-history/page.md', 'quarantine zebra');
  await put(root, 'insights/page.md', 'quarantine zebra');
  const hits = await index.search({
    projectIds: ['p'],
    includeShared: false,
    query: 'zebra',
    limit: 10,
  });
  expect(hits.map((hit) => hit.path)).toEqual(['insights/page.md']);
});

it('keeps superseded decisions out and marks the current one', async () => {
  const index = new KnowledgeSearchIndex(ctx.store, dataRoot);
  const source = { sessionId: 's', confirmationMessageSeq: 1 };
  const first = await recordProjectDecision(dataRoot, 'p', source, {
    operation: 'record_decision',
    requestId: 'a',
    title: 'Retention',
    decision: 'Keep exports for 30 days.',
  });
  await recordProjectDecision(dataRoot, 'p', source, {
    operation: 'record_decision',
    requestId: 'b',
    title: 'Retention',
    decision: 'Keep exports for 90 days.',
    predecessor: { id: first.id, digest: first.digest },
  });
  const hits = await index.search({
    projectIds: ['p'],
    includeShared: false,
    query: 'exports',
    limit: 10,
  });
  expect(hits).toEqual([expect.objectContaining({ kind: 'decision', status: 'current' })]);
  expect(hits[0]!.excerpt).toContain('90');
  expect(hits[0]!.excerpt).not.toContain('verity-decision');
});

it('searches extracted source text under the source path and shared knowledge on request', async () => {
  const index = new KnowledgeSearchIndex(ctx.store, dataRoot);
  const root = projectKnowledgeDir(dataRoot, 'p');
  await put(root, 'sources/documents/offer.pdf', '%PDF');
  const extracted = knowledgeExtractionPath(root, 'sources/documents/offer.pdf');
  await mkdir(join(extracted, '..'), { recursive: true });
  await writeFile(extracted, 'Offer valid until March.');
  await put(sharedKnowledgeDir(dataRoot), 'insights/style.md', 'March style guide');
  const query = { projectIds: ['p'], query: 'March', limit: 10 };
  expect((await index.search({ ...query, includeShared: false })).map((hit) => hit.path)).toEqual([
    'sources/documents/offer.pdf',
  ]);
  const both = await index.search({ ...query, includeShared: true });
  expect(both.map((hit) => knowledgeLink(hit)).sort()).toEqual([
    'verity://knowledge/p/sources/documents/offer.pdf',
    'verity://knowledge/shared/insights/style.md',
  ]);
});

it('splits long pages along headings and keeps the heading with each passage', () => {
  const text = `# Guide\n\n## Setup\n\n${'word '.repeat(400)}\n\n## Usage\n\nRun it.`;
  const chunks = knowledgeChunks(text, 'guide', 'wiki');
  expect(chunks.at(-1)).toEqual({
    title: 'Guide › Usage',
    kind: 'wiki',
    text: '## Usage\n\nRun it.',
  });
  expect(chunks.every((chunk) => chunk.text.length <= 1_600)).toBe(true);
});

it('takes a section heading only from the first line of a block', () => {
  const chunks = knowledgeChunks('# Guide\n\n#tag note\n## Not a heading here', 'guide', 'wiki');
  expect(chunks.map((chunk) => chunk.title)).toEqual(['Guide']);
});

it('does not index extracted text that a link places outside the knowledge folder', async () => {
  const index = new KnowledgeSearchIndex(ctx.store, dataRoot);
  const root = projectKnowledgeDir(dataRoot, 'p');
  const outside = await mkdtemp(join(tmpdir(), 'knowledge-outside-'));
  try {
    await put(outside, 'documents/offer.pdf.md', 'Private outside walrus.');
    await put(root, 'sources/documents/offer.pdf', '%PDF');
    // `.text/sources` points out of the project: the extracted text is not the project's.
    await mkdir(join(root, '.text'), { recursive: true });
    await symlink(outside, join(root, '.text', 'sources'));
    expect(
      await index.search({ projectIds: ['p'], includeShared: false, query: 'walrus', limit: 5 }),
    ).toEqual([]);
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});

it('links a file whose name has parentheses so a Markdown link keeps it whole', () => {
  expect(knowledgeLink({ projectId: 'p', path: 'sources/offer (1).pdf' })).toBe(
    'verity://knowledge/p/sources/offer%20%281%29.pdf',
  );
});

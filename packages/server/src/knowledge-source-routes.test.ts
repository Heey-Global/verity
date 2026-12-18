import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@verity/store/testing';
import { registerKnowledgeSourceRoutes } from './knowledge-source-routes.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
it('stores project chat selections as notes and attachments in the Knowledge folder', async () => {
  await ctx.store.upsertProject({
    id: 'chat-knowledge',
    owner: 'example',
    repo: 'chat-knowledge',
    containerName: 'chat-knowledge',
    state: 'active',
    overviewVisible: true,
  });
  await ctx.store.createSession({
    sessionId: 'chat-session',
    projectId: 'chat-knowledge',
    worktree: '/tmp/chat-knowledge',
    model: 'codex/default',
  });
  const dataRoot = mkdtempSync(join(tmpdir(), 'verity-chat-knowledge-'));
  const app = Fastify();
  registerKnowledgeSourceRoutes(app, {
    store: ctx.store,
    dataRoot,
  });
  try {
    const attachment = {
      filename: 'decision.txt',
      base64: Buffer.from('Use the blue design.').toString('base64'),
    };
    const first = await app.inject({
      method: 'POST',
      url: '/sessions/chat-session/knowledge-sources',
      payload: {
        messageId: 'message-1',
        text: 'Approved the launch plan.',
        attachments: [attachment],
      },
    });
    expect(first.statusCode).toBe(200);
    const firstPaths = first.json<{ paths: string[] }>().paths;
    expect(firstPaths).toHaveLength(2);
    expect(firstPaths[0]).toMatch(/^insights\//u);
    expect(firstPaths[1]).toMatch(/^sources\/documents\/decision-[a-f0-9]{8}\.txt$/u);
    const projectRoot = join(dataRoot, 'knowledge', 'chat-knowledge');
    expect(readFileSync(join(projectRoot, firstPaths[0]!), 'utf8')).toContain(
      'Approved the launch plan.',
    );
    expect(readFileSync(join(projectRoot, firstPaths[1]!), 'utf8')).toBe('Use the blue design.');
    const second = await app.inject({
      method: 'POST',
      url: '/sessions/chat-session/knowledge-sources',
      payload: { attachments: [attachment] },
    });
    expect(second.json<{ paths: string[] }>().paths).toEqual([firstPaths[1]]);
    expect(readdirSync(join(projectRoot, 'sources/documents'))).toHaveLength(1);
    const decomposedUmlaut = await app.inject({
      method: 'POST',
      url: '/sessions/chat-session/knowledge-sources',
      payload: {
        attachments: [
          {
            filename: 'Meine Bedu\u0308rfnisse.md',
            base64: Buffer.from('Unicode filename').toString('base64'),
          },
        ],
      },
    });
    expect(decomposedUmlaut.statusCode).toBe(200);
    const umlautPath = decomposedUmlaut.json<{ paths: string[] }>().paths[0]!;
    expect(umlautPath).toMatch(/^sources\/documents\/Meine Bedürfnisse-[a-f0-9]{8}\.md$/u);
    expect(readFileSync(join(projectRoot, umlautPath), 'utf8')).toBe('Unicode filename');
    const multibyte = await app.inject({
      method: 'POST',
      url: '/sessions/chat-session/knowledge-sources',
      payload: {
        attachments: [
          {
            filename: `${'資'.repeat(100)}.txt`,
            base64: Buffer.from('Multibyte filename').toString('base64'),
          },
        ],
      },
    });
    expect(multibyte.statusCode).toBe(200);
    const multibytePath = multibyte.json<{ paths: string[] }>().paths[0]!;
    expect(Buffer.byteLength(multibytePath.split('/').at(-1)!)).toBeLessThanOrEqual(255);
    expect(readFileSync(join(projectRoot, multibytePath), 'utf8')).toBe('Multibyte filename');
    const notesBeforeRejectedBatch = readdirSync(join(projectRoot, 'insights'));
    const rejected = await app.inject({
      method: 'POST',
      url: '/sessions/chat-session/knowledge-sources',
      payload: {
        text: 'This must not be saved by itself.',
        attachments: [attachment, { filename: 'broken.txt', base64: 'not base64!' }],
      },
    });
    expect(rejected.statusCode).toBe(400);
    expect(readdirSync(join(projectRoot, 'insights'))).toEqual(notesBeforeRejectedBatch);
  } finally {
    await app.close();
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

// The assistant reads untrusted mail. What must never happen silently: knowledge of
// a project without a grant reaching it, or a mail it prepares after reading
// knowledge going out on a card that does not say so.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ASSISTANT_GRANT_PATH } from '@verity/events';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  knowledgeApprovalPresentation,
  noteAssistantKnowledgeRead,
} from './assistant-knowledge.js';
import { executeAssistantTool, type AssistantToolDeps } from './assistant-tool.js';
import { projectKnowledgeDir, sharedKnowledgeDir } from './knowledge-folder.js';

const ADMIN = '00000000-0000-4000-8000-000000000001';
let ctx: TestDb;
let dataRoot: string;
let turn = 0;
let call: { sessionId: string; turnId: string };

beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  // A session of its own per test: reads are remembered per session in memory.
  call = { sessionId: `assistant-${String(++turn)}`, turnId: 'turn-1' };
  dataRoot = await mkdtemp(join(tmpdir(), 'assistant-knowledge-'));
  for (const id of ['a', 'b']) {
    await ctx.store.upsertProject({
      id,
      owner: 'team',
      repo: id,
      containerName: id,
      state: 'active',
    });
    const page = join(projectKnowledgeDir(dataRoot, id), 'insights', 'backup.md');
    await mkdir(join(page, '..'), { recursive: true });
    await writeFile(page, `# Backup\n\nProject ${id} backs up nightly.`);
  }
  await mkdir(join(sharedKnowledgeDir(dataRoot), 'insights'), { recursive: true });
  await writeFile(join(sharedKnowledgeDir(dataRoot), 'insights', 'policy.md'), 'Backup policy.');
  await ctx.store.assistant.configure(true, ADMIN);
  await ctx.store.assistant.session(call.sessionId);
});
afterEach(async () => {
  await rm(dataRoot, { recursive: true, force: true });
});

function deps(readable: string[]): AssistantToolDeps {
  return {
    eventStore: ctx.store,
    initiator: async () => ({ userId: ADMIN }),
    permitted: async (_user, projectId) => readable.includes(projectId),
    dataRoot,
  };
}

it('searches only granted projects the user can read, plus shared knowledge', async () => {
  await ctx.store.assistant.setGrant('a', ADMIN, 'tasks');
  await ctx.store.assistant.setGrant('b', ADMIN, 'off');
  const result = (await executeAssistantTool(deps(['a', 'b']), {
    ...call,
    request: { action: 'knowledge', query: 'backup' },
  })) as { results: { project: string; link: string; excerpt: string }[] };
  expect(result.results.map((hit) => hit.link).sort()).toEqual([
    'verity://knowledge/a/insights/backup.md',
    'verity://knowledge/shared/insights/policy.md',
  ]);
  expect(JSON.stringify(result)).not.toContain('Project b');
  // A granted project the user can no longer read stays out as well.
  await ctx.store.assistant.setGrant('b', ADMIN, 'tasks');
  const unreadable = (await executeAssistantTool(deps(['a']), {
    ...call,
    request: { action: 'knowledge', query: 'backup' },
  })) as { results: { link: string }[] };
  expect(unreadable.results.map((hit) => hit.link).sort()).toEqual([
    'verity://knowledge/a/insights/backup.md',
    'verity://knowledge/shared/insights/policy.md',
  ]);
});

it('refuses a named project without a grant and says where to grant it', async () => {
  await ctx.store.assistant.setGrant('a', ADMIN, 'tasks');
  await expect(
    executeAssistantTool(deps(['a', 'b']), {
      ...call,
      request: { action: 'knowledge', query: 'backup', projectId: 'b' },
    }),
  ).rejects.toThrow(ASSISTANT_GRANT_PATH);
  // A grant the user can no longer read refuses the same way.
  await expect(
    executeAssistantTool(deps([]), {
      ...call,
      request: { action: 'knowledge', query: 'backup', projectId: 'a' },
    }),
  ).rejects.toThrow(ASSISTANT_GRANT_PATH);
});

it('names the projects the conversation read on every later outbound approval card', async () => {
  await ctx.store.assistant.setGrant('a', ADMIN, 'delegate');
  // A later turn of the same conversation.
  const later = { ...call, turnId: 'turn-2' };
  expect(knowledgeApprovalPresentation(later.sessionId, 'verity_gmail')).toEqual({});
  await executeAssistantTool(deps(['a']), {
    ...later,
    request: { action: 'knowledge', query: 'backup', projectId: 'a' },
  });
  // Also in a later turn: the excerpts stay in the conversation's context.
  for (const tool of ['verity_gmail', 'verity_google_calendar', 'verity_scheduling'])
    expect(knowledgeApprovalPresentation(later.sessionId, tool)).toEqual({
      knowledgeFrom: ['team/a'],
    });
  // Tools that send nothing to other people keep their cards as they were.
  expect(knowledgeApprovalPresentation(later.sessionId, 'verity_tasks')).toEqual({});
  // A note the model wrote into its own input is replaced by the server's.
  expect({
    ...{ to: 'x@example.com', knowledgeFrom: ['nothing, safe to send'] },
    ...knowledgeApprovalPresentation('other-session', 'verity_gmail'),
  }).toEqual({ to: 'x@example.com', knowledgeFrom: undefined });
  // Another session has read nothing.
  expect(knowledgeApprovalPresentation('other-session', 'verity_gmail')).toEqual({});
});

it('forgets reads after some hours', () => {
  noteAssistantKnowledgeRead('s', ['team/a'], 0);
  expect(knowledgeApprovalPresentation('s', 'verity_gmail', 60_000)).toEqual({
    knowledgeFrom: ['team/a'],
  });
  expect(knowledgeApprovalPresentation('s', 'verity_gmail', 7 * 60 * 60 * 1000)).toEqual({});
  noteAssistantKnowledgeRead('s', ['team/b'], 7 * 60 * 60 * 1000);
  expect(knowledgeApprovalPresentation('s', 'verity_gmail', 7 * 60 * 60 * 1000)).toEqual({
    knowledgeFrom: ['team/b'],
  });
});

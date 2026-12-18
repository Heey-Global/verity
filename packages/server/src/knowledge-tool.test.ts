import { describe, expect, it } from 'vitest';
import { knowledgeToolRequestSchema } from './knowledge-tool.js';

describe('knowledge tool boundary', () => {
  it('keeps decision identity, provenance and pagination inside the project boundary', () => {
    const decision = {
      operation: 'record_decision',
      requestId: 'exports-30',
      title: 'Exports',
      decision: '30 days',
    };
    expect(knowledgeToolRequestSchema.safeParse(decision).success).toBe(true);
    for (const invalid of [
      { ...decision, projectId: 'another-project' },
      { ...decision, sessionId: 'another-session' },
      { ...decision, requestId: '../outside' },
      { ...decision, confirmationMessageSeq: -1 },
      { ...decision, predecessor: { id: '../outside', digest: 'a'.repeat(64) } },
      { operation: 'lookup_decisions', path: '/knowledge/shared' },
      { operation: 'lookup_decisions', offset: -1 },
    ])
      expect(knowledgeToolRequestSchema.safeParse(invalid).success).toBe(false);
  });
  it('bounds page requests and refuses caller-supplied authority', () => {
    const request = { operation: 'read_wiki_page', path: 'insights/index.md' };
    expect(knowledgeToolRequestSchema.safeParse(request).success).toBe(true);
    for (const invalid of [
      { ...request, projectId: 'other' },
      { ...request, offset: -1 },
      { ...request, offset: 4_000_001 },
      { ...request, path: 'x'.repeat(513) },
    ])
      expect(knowledgeToolRequestSchema.safeParse(invalid).success).toBe(false);
  });

  it('accepts a bounded project source import and rejects destination traversal', () => {
    expect(
      knowledgeToolRequestSchema.parse({
        operation: 'import_source',
        sourcePath: 'docs/meetings/planning.md',
        destination: 'meetings',
        path: 'planning.md',
      }),
    ).toMatchObject({ operation: 'import_source', destination: 'meetings' });
    for (const path of [
      '../planning.md',
      'nested/../planning.md',
      '.',
      '/planning.md',
      '.hidden/planning.md',
    ]) {
      expect(
        knowledgeToolRequestSchema.safeParse({
          operation: 'import_source',
          sourcePath: 'docs/meetings/planning.md',
          destination: 'meetings',
          path,
        }).success,
      ).toBe(false);
    }
    expect(
      knowledgeToolRequestSchema.safeParse({
        operation: 'import_source',
        sourcePath: 'docs/meetings/planning.md',
        destination: 'meetings',
        path: 'nested/planning.md',
      }).success,
    ).toBe(true);
  });

  it('accepts a bounded Shared insight publication', () => {
    expect(
      knowledgeToolRequestSchema.parse({
        operation: 'publish_shared',
        path: 'coaching/profile.md',
        sharedPath: 'coaching/profile.md',
        expectedDigest: 'a'.repeat(64),
      }),
    ).toMatchObject({ operation: 'publish_shared', path: 'coaching/profile.md' });
  });

  it('refuses caller-supplied authority', () => {
    expect(
      knowledgeToolRequestSchema.safeParse({
        operation: 'publish_shared',
        path: 'profile.md',
        projectId: 'other',
      }).success,
    ).toBe(false);
  });

  // The retired database library answered these with Wiki-era errors that sent
  // agents looking for a Wiki action which no longer exists. Knowledge is the
  // `/knowledge` directory now; none of them may come back through this tool.
  it('does not expose the retired managed-library operations', () => {
    // Each payload is one the retired schema accepted, so only the missing
    // operation, not a stray field, can make it fail.
    for (const request of [
      { operation: 'list' },
      { operation: 'read', documentId: 'doc' },
      { operation: 'read_original', documentId: 'doc' },
      { operation: 'create', folderId: 'folder', title: 'Notes', bodyMarkdown: 'text' },
      {
        operation: 'edit',
        documentId: 'doc',
        expectedRevisionId: 'rev',
        title: 'Notes',
        bodyMarkdown: 'text',
      },
    ]) {
      expect(knowledgeToolRequestSchema.safeParse(request).success).toBe(false);
    }
  });

  // `search` is the one retired name that came back: it now ranks the `/knowledge` files.
  it('searches the knowledge files by words and a scope', () => {
    expect(
      knowledgeToolRequestSchema.safeParse({ operation: 'search', query: 'backup', scope: 'all' })
        .success,
    ).toBe(true);
    expect(
      knowledgeToolRequestSchema.safeParse({ operation: 'search', query: 'backup', scope: 'other' })
        .success,
    ).toBe(false);
  });
});

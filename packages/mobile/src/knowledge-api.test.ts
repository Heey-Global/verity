import { describe, expect, it, vi } from 'vitest';
import { VerityApiError, VerityClient } from './api.js';

describe('knowledge client', () => {
  it('carries the loaded revision to the server and encodes document identifiers', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          document: {
            id: 'a/b',
            folderId: 'folder',
            title: 'Rules',
            bodyMarkdown: 'new',
            currentRevisionId: 'v2',
          },
        }),
        { status: 200 },
      ),
    );
    const client = new VerityClient({ baseUrl: 'https://example.test', fetch: transport });
    await client.saveKnowledgeDocument('a/b', {
      title: 'Rules',
      bodyMarkdown: 'new',
      expectedRevisionId: 'v1',
    });
    expect(transport.mock.calls[0]?.[0]).toContain('/knowledge/documents/a%2Fb');
    expect(JSON.parse(transport.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      expectedRevisionId: 'v1',
    });
  });
  it('rejects unknown grant modes instead of accepting authority from a malformed response', async () => {
    const client = new VerityClient({
      baseUrl: 'https://example.test',
      fetch: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ grants: [{ folderId: 'f', mode: 'owner' }] }), {
          status: 200,
        }),
      ),
    });
    await expect(client.listKnowledgeGrants('p')).rejects.toThrow();
  });
});

it('sends the reviewed policy token with a move and preserves pagination parameters', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          document: { id: 'doc', folderId: 'new', title: 'Rules', currentRevisionId: 'v1' },
        }),
      ),
    )
    .mockResolvedValueOnce(new Response(JSON.stringify({ documents: [] })));
  const client = new VerityClient({ baseUrl: 'https://example.test', fetch: transport });
  await client.moveKnowledgeDocument('doc', 'new', 'reviewed-policy');
  expect(JSON.parse(transport.mock.calls[0]?.[1]?.body as string)).toEqual({
    folderId: 'new',
    expectedPolicyToken: 'reviewed-policy',
  });
  await client.listKnowledgeDocuments('new', 'rules', 100, 100);
  expect(transport.mock.calls[1]?.[0]).toContain('offset=100&limit=100');
});

it('preserves structured errors for unavailable knowledge', async () => {
  const client = new VerityClient({
    baseUrl: 'https://example.test',
    fetch: vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ code: 'knowledgeUnavailable', error: 'Knowledge source unavailable' }),
          { status: 409 },
        ),
      ),
  });
  await expect(client.listKnowledgeGrants('p')).rejects.toMatchObject({
    status: 409,
    code: 'knowledgeUnavailable',
  });
});

it('loads the requested history page and preserves the originating session', async () => {
  const revisions = [
    {
      id: 'old',
      documentId: 'doc',
      bodyMarkdown: 'historical',
      authorIdentity: 'agent',
      projectId: 'p',
      sessionId: 's',
      turnId: 't',
      createdAt: '2026-09-19T00:00:00Z',
    },
  ];
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(JSON.stringify({ revisions })));
  const client = new VerityClient({ baseUrl: 'https://example.test', fetch: transport });
  expect(await client.listKnowledgeRevisions('doc', 100, 50)).toEqual(revisions);
  expect(transport.mock.calls[0]?.[0]).toContain('/revisions?offset=100&limit=50');
});

it('keeps fixed grant metadata', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({ grants: [{ folderId: 'sources', mode: 'read', fixed: 'project' }] }),
      ),
    );
  const client = new VerityClient({ baseUrl: 'https://example.test', fetch: transport });
  expect(await client.listKnowledgeGrants('project')).toEqual([
    { folderId: 'sources', mode: 'read', fixed: 'project' },
  ]);
});

it('downloads exact original bytes and URL-encodes source revisions', async () => {
  const bytes = new Uint8Array([0, 255, 137, 80, 78, 71]);
  const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(bytes));
  const client = new VerityClient({ baseUrl: 'https://example.test', fetch: transport });
  expect(new Uint8Array(await client.downloadKnowledgeOriginal('doc/id', 'revision/id'))).toEqual(
    bytes,
  );
  expect(transport.mock.calls[0]?.[0]).toContain(
    '/knowledge/documents/doc%2Fid/original?revisionId=revision%2Fid',
  );
});

it('round-trips original metadata and bytes through the portable source bundle', async () => {
  const bundle = {
    version: 1,
    documents: [
      {
        path: 'Sources/Logo.png.md',
        bodyMarkdown: 'Logo original',
        original: {
          filename: 'Logo.png',
          mediaType: 'image/png',
          base64: 'iVBORw==',
          sha256: 'digest',
          processingState: 'ready',
          processingNote: 'Raster preview available',
          locators: [],
          previews: [{ label: 'Original', mediaType: 'image/png', base64: 'iVBORw==' }],
        },
      },
    ],
  };
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify(bundle)))
    .mockResolvedValueOnce(new Response(JSON.stringify({ imported: 1 })));
  const client = new VerityClient({ baseUrl: 'https://example.test', fetch: transport });
  const exported = await client.exportKnowledgeSourceBundle('source/folder');
  await client.importKnowledgeSourceBundle('destination', exported);
  expect(JSON.parse(transport.mock.calls[1]?.[1]?.body as string)).toEqual({
    folderId: 'destination',
    ...bundle,
  });
  expect(transport.mock.calls[0]?.[0]).toContain('folderId=source%2Ffolder');
});

it('keeps knowledge methods overridable on the client prototype', async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(
      JSON.stringify({
        document: {
          id: 'document',
          folderId: 'folder',
          title: 'Rules',
          currentRevisionId: 'revision',
        },
      }),
      { status: 200 },
    ),
  );
  class CustomizedClient extends VerityClient {
    override async getKnowledgeDocument(id: string, revisionId?: string) {
      const document = await super.getKnowledgeDocument(id, revisionId);
      return { ...document, title: `Customized ${document.title}` };
    }
  }
  const client = new CustomizedClient({ baseUrl: 'https://example.test', fetch: transport });

  expect((await client.getKnowledgeDocument('document', 'revision')).title).toBe(
    'Customized Rules',
  );
  expect(transport.mock.calls[0]?.[0]).toContain(
    '/knowledge/documents/document?revisionId=revision',
  );
});

it('throws the facade error class from extracted knowledge requests', async () => {
  const client = new VerityClient({
    baseUrl: 'https://example.test',
    fetch: vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 })),
  });
  await expect(client.getKnowledgeDocument('document')).rejects.toBeInstanceOf(VerityApiError);
});

describe('knowledge mutation and transfer contracts', () => {
  const folder = { id: 'folder/a', name: 'Guides', parentId: null };
  const document = {
    id: 'document/a',
    folderId: folder.id,
    title: 'Guide',
    currentRevisionId: 'v1',
  };
  const documents = [{ path: 'guide.md', bodyMarkdown: '# Guide' }];
  const grants = [{ folderId: folder.id, mode: 'read_write' as const }];
  const createDocument = { folderId: folder.id, title: 'Guide', bodyMarkdown: '# Guide' };

  const cases: {
    name: string;
    call: (client: VerityClient) => Promise<unknown>;
    path: string;
    method: string;
    body?: unknown;
    response: unknown;
    expected: unknown;
  }[] = [
    {
      name: 'creates a folder at the requested parent',
      call: (client) => client.createKnowledgeFolder({ name: folder.name, parentId: null }),
      path: '/knowledge/folders',
      method: 'POST',
      body: { name: folder.name, parentId: null },
      response: { folder },
      expected: folder,
    },
    {
      name: 'carries the reviewed folder policy token',
      call: (client) =>
        client.updateKnowledgeFolder(folder.id, {
          name: 'Renamed',
          expectedPolicyToken: 'reviewed',
        }),
      path: '/knowledge/folders/folder%2Fa',
      method: 'PATCH',
      body: { name: 'Renamed', expectedPolicyToken: 'reviewed' },
      response: { folder: { ...folder, name: 'Renamed' } },
      expected: { ...folder, name: 'Renamed' },
    },
    {
      name: 'deletes a folder with an encoded identifier',
      call: (client) => client.deleteKnowledgeFolder(folder.id),
      path: '/knowledge/folders/folder%2Fa',
      method: 'DELETE',
      response: {},
      expected: undefined,
    },
    {
      name: 'creates a document with its Markdown',
      call: (client) => client.createKnowledgeDocument(createDocument),
      path: '/knowledge/documents',
      method: 'POST',
      body: createDocument,
      response: { document },
      expected: document,
    },
    {
      name: 'deletes a document with an encoded identifier',
      call: (client) => client.deleteKnowledgeDocument(document.id),
      path: '/knowledge/documents/document%2Fa',
      method: 'DELETE',
      response: {},
      expected: undefined,
    },
    {
      name: 'saves project grant modes through the authenticated transport',
      call: (client) => client.saveKnowledgeGrants('project/a', grants),
      path: '/projects/project%2Fa/knowledge-grants',
      method: 'PUT',
      body: { grants },
      response: { grants },
      expected: grants,
    },
    {
      name: 'exports the requested folder with document paths',
      call: (client) => client.exportKnowledge(folder.id),
      path: '/knowledge/export?folderId=folder%2Fa',
      method: 'GET',
      response: { documents },
      expected: { documents },
    },
    {
      name: 'imports document paths and reports the accepted count',
      call: (client) => client.importKnowledge(folder.id, documents),
      path: '/knowledge/import',
      method: 'POST',
      body: { folderId: folder.id, documents },
      response: { imported: 1 },
      expected: 1,
    },
  ];

  it.each(cases)('$name', async (contract) => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(contract.response), { status: 200 }));
    const client = new VerityClient({
      baseUrl: 'https://example.test',
      fetch: transport,
      getToken: () => 'paired-device',
    });
    expect(await contract.call(client)).toEqual(contract.expected);
    expect(transport).toHaveBeenCalledTimes(1);
    const [url, init] = transport.mock.calls[0]!;
    expect(url).toBe(`https://example.test${contract.path}`);
    expect(init?.method).toBe(contract.method);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer paired-device');
    if (contract.body === undefined) {
      expect(init?.body).toBeUndefined();
    } else {
      expect(JSON.parse(init?.body as string)).toEqual(contract.body);
      expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    }
  });
});

describe('Wiki conflicts and maintenance', () => {
  const respond = (...bodies: Array<[unknown, number]>) => {
    const transport = vi.fn<typeof fetch>();
    for (const [body, status] of bodies)
      transport.mockResolvedValueOnce(
        new Response(status === 204 ? null : JSON.stringify(body), { status }),
      );
    return transport;
  };

  it('reads maintenance, and treats a server without it as null', async () => {
    const status = { lastRunAt: null, open: 3, waitingReason: 'busy', waitingSince: null };
    const transport = respond(
      [status, 200],
      [{ error: 'Not Found', message: 'Route GET not found' }, 404],
    );
    const client = new VerityClient({ baseUrl: 'https://example.test', fetch: transport });
    expect(await client.getWikiMaintenance('p/1')).toEqual(status);
    expect(transport.mock.calls[0]?.[0]).toBe(
      'https://example.test/projects/p%2F1/knowledge/maintenance',
    );
    expect(await client.getWikiMaintenance('p/1')).toBeNull();
  });

  it('reads a conflict and resolves it with the version that was shown', async () => {
    const conflict = {
      id: 'c'.repeat(24),
      path: 'page.md',
      current: { content: 'a', version: 'v1' },
      proposed: 'b',
      deletion: false,
      binary: false,
      createdAt: '2026-12-18T00:00:00.000Z',
    };
    const transport = respond([conflict, 200], [null, 204]);
    const client = new VerityClient({ baseUrl: 'https://example.test', fetch: transport });
    expect(await client.getWikiConflict('p', conflict.id)).toEqual(conflict);
    await client.resolveWikiConflict('p', conflict.id, 'proposed', 'v1');
    expect(transport.mock.calls[1]?.[0]).toBe(
      `https://example.test/projects/p/knowledge/conflicts/${conflict.id}/resolve`,
    );
    expect(JSON.parse(transport.mock.calls[1]?.[1]?.body as string)).toEqual({
      keep: 'proposed',
      version: 'v1',
    });
  });

  it('keeps a refused resolve an error the app can show', async () => {
    const transport = respond([{ error: 'The page changed since the conflict was opened.' }, 409]);
    const client = new VerityClient({ baseUrl: 'https://example.test', fetch: transport });
    await expect(client.resolveWikiConflict('p', 'c'.repeat(24), 'current', null)).rejects.toThrow(
      VerityApiError,
    );
  });
});

import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { createGoogleDriveAgentTool, type GoogleDriveAgentApi } from './google-drive-agent-tool.js';
import { googleDriveRequestSchema, googleDriveIsMutation } from './google-drive-request.js';
import { withProjectTransportAuthority } from './project-transport-authority.js';
import { GoogleDriveError, type DriveFile } from './google-drive.js';

const input = { projectId: 'p1', sessionId: 's1', turnId: 't1', invocationId: 'i1' };
const root = { id: 'root', name: 'Project', mimeType: 'application/vnd.google-apps.folder' };

function setup(
  files: Record<string, DriveFile> = {},
  worktree?: string,
  mayWriteWorkspace: () => Promise<boolean> = async () => true,
) {
  const all: Record<string, DriveFile> = { root, ...files };
  const download = vi.fn(async (): Promise<Uint8Array> => new TextEncoder().encode('hello'));
  const exportFile = vi.fn(async () => new TextEncoder().encode('# doc'));
  const create = vi.fn(
    async (_token: string, value: Parameters<GoogleDriveAgentApi['create']>[1]) => ({
      id: 'new',
      name: value.name,
      mimeType: value.mimeType,
      parents: [value.parentId],
    }),
  );
  const drive: GoogleDriveAgentApi = {
    get: vi.fn(async (_token: string, id: string) => {
      const file = all[id];
      if (!file) throw new Error('missing');
      return file;
    }),
    list: vi.fn(async (request: Parameters<GoogleDriveAgentApi['list']>[0]) => ({
      files: Object.values(all).filter((file) =>
        request.query
          ? file.name.includes(request.query)
          : request.parentId !== undefined && file.parents?.includes(request.parentId),
      ),
    })),
    download,
    export: exportFile,
    create,
    mutate: vi.fn(async (_token, id, value) => ({
      ...all[id]!,
      name: value.name ?? all[id]!.name,
      version: 'next',
    })),
  };
  const eventStore = {
    getCompletedGoogleWorkspaceInvocation: vi.fn(
      async (): Promise<{ result: unknown } | undefined> => undefined,
    ),
    getSession: vi.fn(async () => ({ projectId: 'p1', ...(worktree ? { worktree } : {}) })),
    getProjectSettings: vi.fn(async () => ({ googleDriveFolderId: 'root' }) as never),
    setSessionWorkspaceFile: vi.fn(async () => undefined),
    claimGoogleWorkspaceInvocation: vi.fn(async () => ({ status: 'claimed' as const })),
    completeGoogleWorkspaceInvocation: vi.fn(async () => undefined),
  };
  const tool = createGoogleDriveAgentTool({
    eventStore,
    googleAccessToken: async () => 'token',
    drive,
    mayWriteWorkspace,
  });
  return { tool, drive, eventStore, download, exportFile, create };
}

describe('project Google Drive agent tool', () => {
  it('lists the linked folder and enforces session project authority', async () => {
    const { tool } = setup({
      a: { id: 'a', name: 'A', mimeType: 'text/plain', parents: ['root'] },
    });
    await expect(tool.invoke({ ...input, request: { action: 'list' } })).resolves.toMatchObject({
      files: [{ id: 'a' }],
    });
    await expect(
      tool.invoke({ ...input, projectId: 'other', request: { action: 'list' } }),
    ).rejects.toThrow('calling session');
  });

  it('filters global search results and rejects reads outside the linked ancestry', async () => {
    const { tool, download } = setup({
      inside: { id: 'inside', name: 'Plan', mimeType: 'text/plain', parents: ['root'] },
      outside: { id: 'outside', name: 'Plan', mimeType: 'text/plain', parents: ['elsewhere'] },
      elsewhere: {
        id: 'elsewhere',
        name: 'Elsewhere',
        mimeType: 'application/vnd.google-apps.folder',
      },
    });
    await expect(
      tool.invoke({ ...input, request: { action: 'search', query: 'Plan' } }),
    ).resolves.toMatchObject({ files: [{ id: 'inside' }] });
    await expect(
      tool.invoke({ ...input, request: { action: 'read', fileId: 'outside' } }),
    ).rejects.toThrow('outside the linked');
    expect(download).not.toHaveBeenCalled();
  });

  it('reads native Docs by export and uploads into an authorized nested folder', async () => {
    const { tool, exportFile, create } = setup({
      docs: {
        id: 'docs',
        name: 'Brief',
        mimeType: 'application/vnd.google-apps.document',
        parents: ['root'],
      },
      nested: {
        id: 'nested',
        name: 'Nested',
        mimeType: 'application/vnd.google-apps.folder',
        parents: ['root'],
      },
    });
    await expect(
      tool.invoke({ ...input, request: { action: 'read', name: 'Brief' } }),
    ).resolves.toMatchObject({ encoding: 'utf8', content: '# doc' });
    await tool.invoke({
      ...input,
      request: {
        action: 'upload',
        name: 'note.txt',
        mimeType: 'text/plain',
        content: 'hi',
        folderId: 'nested',
      },
    });
    expect(exportFile).toHaveBeenCalledWith('token', 'docs', 'text/markdown');
    expect(create).toHaveBeenCalledWith(
      'token',
      expect.objectContaining({ parentId: 'nested', bytes: Buffer.from('hi') }),
    );
  });

  it('selects an authorized native file for the existing Workspace editor', async () => {
    const { tool, eventStore } = setup({
      deck: {
        id: 'deck',
        name: 'Roadmap',
        mimeType: 'application/vnd.google-apps.presentation',
        parents: ['root'],
      },
    });
    await expect(
      tool.invoke({ ...input, request: { action: 'select_workspace_file', name: 'Roadmap' } }),
    ).resolves.toMatchObject({ selected: true, kind: 'slides' });
    expect(eventStore.setSessionWorkspaceFile).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', fileId: 'deck', kind: 'slides' }),
    );
  });

  it('checks every search page before resolving a file name', async () => {
    const { tool, drive } = setup({
      late: { id: 'late', name: 'Plan', mimeType: 'text/plain', parents: ['root'] },
    });
    const list = vi
      .fn<GoogleDriveAgentApi['list']>()
      .mockResolvedValueOnce({ files: [], nextPageToken: 'page-2' })
      .mockResolvedValueOnce({
        files: [{ id: 'late', name: 'Plan', mimeType: 'text/plain', parents: ['root'] }],
      });
    drive.list = list;

    await expect(
      tool.invoke({ ...input, request: { action: 'read', name: 'Plan' } }),
    ).resolves.toMatchObject({ content: 'hello' });
    expect(list).toHaveBeenNthCalledWith(2, expect.objectContaining({ pageToken: 'page-2' }));
  });

  it('skips search results whose ancestry is not readable', async () => {
    const { tool, drive } = setup({
      blocked: { id: 'blocked', name: 'Plan', mimeType: 'text/plain', parents: ['hidden'] },
      allowed: { id: 'allowed', name: 'Plan', mimeType: 'text/plain', parents: ['root'] },
    });
    const originalGet = drive.get;
    drive.get = vi.fn(async (token: string, fileId: string) => {
      if (fileId === 'hidden') throw new GoogleDriveError('forbidden', 'http_403');
      return originalGet(token, fileId);
    });

    await expect(
      tool.invoke({ ...input, request: { action: 'read', name: 'Plan' } }),
    ).resolves.toMatchObject({ file: { id: 'allowed' } });
  });
});

describe('Drive file mutations', () => {
  const file = {
    id: 'file',
    name: 'Note',
    mimeType: 'text/plain',
    parents: ['root'],
    version: 'v1',
  };
  const request = {
    action: 'overwrite',
    fileId: 'file',
    name: 'Note',
    expectedVersion: 'v1',
    content: 'updated',
  };
  it('requires a separate approval and a current version before overwriting', async () => {
    const { tool, drive } = setup({ file });
    await expect(tool.invoke({ ...input, request })).rejects.toThrow('explicit approval');
    await expect(
      tool.invoke({
        ...input,
        approvedByCard: true,
        request: { ...request, expectedVersion: 'old' },
      }),
    ).rejects.toThrow('changed');
    expect(drive.mutate).not.toHaveBeenCalled();
    await tool.invoke({ ...input, approvedByCard: true, request });
    expect(drive.mutate).toHaveBeenCalledWith('token', 'file', {
      expectedVersion: 'v1',
      bytes: Buffer.from('updated'),
      mimeType: 'text/plain',
    });
  });
  it.each([
    { action: 'upload', name: 'New', mimeType: 'text/plain', content: '' },
    { action: 'create_folder', name: 'New' },
    request,
    { action: 'rename', fileId: 'file', name: 'Note', newName: 'Next', expectedVersion: 'v1' },
    { action: 'move', fileId: 'file', name: 'Note', folderId: 'root', expectedVersion: 'v1' },
    { action: 'trash', fileId: 'file', name: 'Note', expectedVersion: 'v1' },
  ])('rejects $action in a read-only project', async (request) => {
    const { tool, drive, eventStore } = setup({ file });
    eventStore.getProjectSettings.mockResolvedValue({
      googleDriveFolderId: 'root',
      googleDriveAccessMode: 'read-only',
    } as never);
    await expect(tool.invoke({ ...input, approvedByCard: true, request })).rejects.toThrow(
      'read-only',
    );
    expect(drive.mutate).not.toHaveBeenCalled();
    expect(drive.create).not.toHaveBeenCalled();
  });
  it('checks both move endpoints and prevents moving a folder into its own descendants', async () => {
    const nested = {
      id: 'nested',
      name: 'Nested',
      mimeType: root.mimeType,
      parents: ['root'],
      version: 'v1',
    };
    const { tool, drive } = setup({
      nested,
      child: { id: 'child', name: 'Child', mimeType: root.mimeType, parents: ['nested'] },
      outside: { id: 'outside', name: 'Outside', mimeType: root.mimeType, parents: [] },
    });
    for (const folderId of ['outside', 'child', 'nested'])
      await expect(
        tool.invoke({
          ...input,
          approvedByCard: true,
          request: {
            action: 'move',
            name: 'Nested',
            fileId: 'nested',
            folderId,
            expectedVersion: 'v1',
          },
        }),
      ).rejects.toThrow();
    expect(drive.mutate).not.toHaveBeenCalled();
  });
  it('trashes an entire folder after approval without permanently deleting it', async () => {
    const folder = {
      id: 'nested',
      name: 'Nested',
      mimeType: root.mimeType,
      parents: ['root'],
      version: 'v1',
    };
    const { tool, drive } = setup({ nested: folder, child: { ...file, parents: ['nested'] } });
    await tool.invoke({
      ...input,
      approvedByCard: true,
      request: { action: 'trash', name: 'Nested', fileId: 'nested', expectedVersion: 'v1' },
    });
    expect(drive.mutate).toHaveBeenCalledWith('token', 'nested', {
      expectedVersion: 'v1',
      trashed: true,
    });
  });
  it('does not overwrite native contents or mutate the linked root', async () => {
    const { tool, drive } = setup({
      native: { ...file, id: 'native', mimeType: 'application/vnd.google-apps.document' },
    });
    await expect(
      tool.invoke({ ...input, approvedByCard: true, request: { ...request, fileId: 'native' } }),
    ).rejects.toThrow('Native');
    await expect(
      tool.invoke({
        ...input,
        approvedByCard: true,
        request: { action: 'trash', fileId: 'root', name: 'Project', expectedVersion: 'v1' },
      }),
    ).rejects.toThrow('linked project folder');
    expect(drive.mutate).not.toHaveBeenCalled();
  });
  it('rechecks revoked folder access before sending any mutation', async () => {
    const { tool, drive, eventStore } = setup({ file });
    eventStore.getProjectSettings
      .mockResolvedValueOnce({ googleDriveFolderId: 'root' } as never)
      .mockResolvedValue({ googleDriveFolderId: null } as never);
    await expect(tool.invoke({ ...input, approvedByCard: true, request })).rejects.toThrow(
      'access changed',
    );
    expect(drive.mutate).not.toHaveBeenCalled();
  });
  it('returns completed retries and refuses uncertain pending writes', async () => {
    const { tool, drive, eventStore } = setup();
    eventStore.claimGoogleWorkspaceInvocation
      .mockResolvedValueOnce({ status: 'completed', result: { id: 'saved' } } as never)
      .mockResolvedValueOnce({ status: 'pending' } as never);
    await expect(
      tool.invoke({ ...input, request: { action: 'create_folder', name: 'New' } }),
    ).resolves.toEqual({ id: 'saved' });
    await expect(
      tool.invoke({ ...input, request: { action: 'create_folder', name: 'New' } }),
    ).rejects.toThrow('may already have happened');
    expect(drive.create).not.toHaveBeenCalled();
  });
});

it('invalidates writes if the connected account changes during metadata lookup', async () => {
  const { tool, drive, eventStore } = setup({
    file: { id: 'file', name: 'Note', mimeType: 'text/plain', parents: ['root'], version: 'v1' },
  });
  Object.assign(eventStore, {
    getVeritySettings: vi
      .fn()
      .mockResolvedValueOnce({
        googleDriveAccountEmail: 'old@example.test',
        googleDriveRefreshToken: 'old',
      })
      .mockResolvedValue({
        googleDriveAccountEmail: 'new@example.test',
        googleDriveRefreshToken: 'new',
      }),
  });
  await expect(
    tool.invoke({
      ...input,
      approvedByCard: true,
      request: { action: 'trash', fileId: 'file', name: 'Note', expectedVersion: 'v1' },
    }),
  ).rejects.toThrow('account changed');
  expect(drive.mutate).not.toHaveBeenCalled();
});
it('invalidates a mutation if the calling session is moved to another project', async () => {
  const { tool, drive, eventStore } = setup();
  eventStore.getSession
    .mockResolvedValueOnce({ projectId: 'p1' })
    .mockResolvedValue({ projectId: 'other' });
  await expect(
    tool.invoke({ ...input, request: { action: 'create_folder', name: 'New' } }),
  ).rejects.toThrow('session changed');
  expect(drive.create).not.toHaveBeenCalled();
});

it.each(['application/vnd.google-apps.document', ' application/vnd.google-apps.document '])(
  'rejects native conversion through an upload with MIME type %s',
  async (mimeType) => {
    const { tool, create } = setup();
    await expect(
      tool.invoke({
        ...input,
        request: { action: 'upload', name: 'New', mimeType, content: 'text' },
      }),
    ).rejects.toThrow('dedicated Workspace tools');
    expect(create).not.toHaveBeenCalled();
  },
);

it.each(['overwrite', 'rename', 'move', 'trash'])(
  'returns completed %s without consulting mutated target state',
  async (action) => {
    const { tool, drive, eventStore } = setup();
    eventStore.getCompletedGoogleWorkspaceInvocation.mockResolvedValue({ result: { id: 'saved' } });
    await expect(
      tool.invoke({
        ...input,
        approvedByCard: true,
        request: {
          action,
          fileId: 'missing',
          name: 'Before',
          expectedVersion: 'old',
          ...(action === 'overwrite' ? { content: 'new' } : {}),
          ...(action === 'rename' ? { newName: 'After' } : {}),
          ...(action === 'move' ? { folderId: 'root' } : {}),
        },
      }),
    ).resolves.toEqual({ id: 'saved' });
    expect(drive.get).not.toHaveBeenCalled();
    expect(drive.mutate).not.toHaveBeenCalled();
  },
);

const documentUrl = 'https://docs.google.com/document/d/shared/edit?usp=drivesdk';
it('reads a shared document URL without a linked folder and without selecting it for editing', async () => {
  const { tool, eventStore, exportFile, drive } = setup({
    shared: { id: 'shared', name: 'Shared', mimeType: 'application/vnd.google-apps.document' },
  });
  eventStore.getProjectSettings.mockResolvedValue({ googleDriveFolderId: null } as never);
  await expect(
    tool.invoke({
      ...input,
      approvedByCard: true,
      request: { action: 'read_document_url', url: documentUrl },
    }),
  ).resolves.toMatchObject({ content: '# doc', encoding: 'utf8' });
  expect(exportFile).toHaveBeenCalledWith('token', 'shared', 'text/markdown');
  expect(vi.spyOn(drive, 'list')).not.toHaveBeenCalled();
  expect(eventStore.setSessionWorkspaceFile).not.toHaveBeenCalled();
  await expect(tool.invoke({ ...input, request: { action: 'list' } })).rejects.toThrow(
    'No Google Drive folder',
  );
  await expect(
    tool.invoke({
      ...input,
      projectId: 'other',
      request: { action: 'read_document_url', url: documentUrl },
    }),
  ).rejects.toThrow('calling session');
});
it.each([
  'http://docs.google.com/document/d/shared/edit',
  'https://docs.google.com.evil.test/document/d/shared/edit',
  'https://evil.test/document/d/shared/edit',
  'https://docs.google.com/spreadsheets/d/shared/edit',
  'https://user@docs.google.com/document/d/shared/edit',
  'https://docs.google.com/document/d/',
])('rejects unsupported document links before calling Google: %s', async (url) => {
  const { tool, drive } = setup();
  await expect(
    tool.invoke({ ...input, request: { action: 'read_document_url', url } }),
  ).rejects.toThrow();
  expect(drive.get).not.toHaveBeenCalled();
});
it.each([
  ['application/vnd.google-apps.folder', false],
  ['application/vnd.google-apps.document', true],
])('does not export unavailable or non-document files', async (mimeType, trashed) => {
  const { tool, exportFile } = setup({
    shared: { id: 'shared', name: 'Shared', mimeType, trashed },
  });
  await expect(
    tool.invoke({ ...input, request: { action: 'read_document_url', url: documentUrl } }),
  ).rejects.toThrow('available Google Docs');
  expect(exportFile).not.toHaveBeenCalled();
});
it('preserves the URL across gateway and executor parsing and classifies link reads as read-only', () => {
  const parsed = googleDriveRequestSchema.parse({ action: 'read_document_url', url: documentUrl });
  expect(googleDriveRequestSchema.parse(parsed)).toEqual(parsed);
  expect(googleDriveIsMutation(parsed)).toBe(false);
});

it.each([null, 'root'])(
  'requires explicit approval for external documents with folder %s',
  async (folderId) => {
    const { tool, eventStore, exportFile } = setup({
      shared: { id: 'shared', name: 'Shared', mimeType: 'application/vnd.google-apps.document' },
    });
    eventStore.getProjectSettings.mockResolvedValue({ googleDriveFolderId: folderId } as never);
    expect(await tool.canReadDocumentWithoutApproval({ ...input, url: documentUrl })).toBe(false);
    await expect(
      tool.invoke({ ...input, request: { action: 'read_document_url', url: documentUrl } }),
    ).rejects.toThrow('explicit approval');
    expect(exportFile).not.toHaveBeenCalled();
    await expect(
      tool.invoke({
        ...input,
        approvedByCard: true,
        request: { action: 'read_document_url', url: documentUrl },
      }),
    ).resolves.toMatchObject({ content: '# doc' });
  },
);
it('automatically reads nested project documents but rejects files moved outside before execution', async () => {
  const shared: DriveFile = {
    id: 'shared',
    name: 'Shared',
    mimeType: 'application/vnd.google-apps.document',
    parents: ['nested'],
  };
  const { tool, exportFile } = setup({
    shared,
    nested: {
      id: 'nested',
      name: 'Nested',
      mimeType: 'application/vnd.google-apps.folder',
      parents: ['root'],
    },
  });
  expect(await tool.canReadDocumentWithoutApproval({ ...input, url: documentUrl })).toBe(true);
  await expect(
    tool.invoke({ ...input, request: { action: 'read_document_url', url: documentUrl } }),
  ).resolves.toMatchObject({ content: '# doc' });
  exportFile.mockClear();
  shared.parents = [];
  await expect(
    tool.invoke({ ...input, request: { action: 'read_document_url', url: documentUrl } }),
  ).rejects.toThrow('explicit approval');
  expect(exportFile).not.toHaveBeenCalled();
});

it('does not persist a Workspace assignment when its folder access disappears during lookup', async () => {
  const { tool, drive, eventStore } = setup({
    doc: {
      id: 'doc',
      name: 'Document',
      mimeType: 'application/vnd.google-apps.document',
      parents: ['root'],
    },
  });
  const original = drive.get;
  drive.get = async (token, id) => {
    const file = await original(token, id);
    eventStore.getProjectSettings.mockResolvedValue(undefined as never);
    return file;
  };
  await expect(
    tool.invoke({ ...input, request: { action: 'select_workspace_file', fileId: 'doc' } }),
  ).rejects.toThrow('access changed');
  expect(eventStore.setSessionWorkspaceFile).not.toHaveBeenCalled();
});

describe('Google Drive workspace transfer', () => {
  async function createWorkspace() {
    // Socket tests need a short TMPDIR, which can be a tiny tmpfs in sandboxes.
    const parent = resolve('.cache/drive-transfer-tests');
    await mkdir(parent, { recursive: true });
    return mkdtemp(join(parent, 'session-'));
  }

  const mimeType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  const file = { id: 'deck', name: 'deck.pptx', mimeType, parents: ['root'], version: 'v1' };
  const upload = (sourcePath: string) => ({
    ...input,
    request: { action: 'upload', sourcePath, name: file.name, mimeType },
  });
  const downloadTo = (destinationPath: string) => ({
    ...input,
    request: { action: 'download', fileId: file.id, destinationPath },
  });

  it.each([
    [
      'PPTX presentation',
      async () => readFile(new URL('./fixtures/blank-slide.pptx', import.meta.url)),
    ],
    ['non-UTF-8 bytes', () => Buffer.from([0, 0xff, 0xfe, 0x80, 0])],
    ['empty payload', () => Buffer.alloc(0)],
  ] as const)('round-trips %s without content in the tool results', async (_label, load) => {
    const payload = await load();
    const worktree = await createWorkspace();
    try {
      const { tool, create, download } = setup({ deck: file }, worktree);
      await writeFile(join(worktree, 'source.pptx'), payload);
      await expect(tool.invoke(upload('source.pptx'))).resolves.toEqual({
        id: 'new',
        name: file.name,
        mimeType,
        parents: ['root'],
      });
      const transmitted = create.mock.calls[0]![1].bytes!;
      expect(transmitted).toEqual(payload);
      download.mockResolvedValueOnce(transmitted);
      await mkdir(join(worktree, 'output'));
      await expect(tool.invoke(downloadTo('output/copy.pptx'))).resolves.toEqual({
        file,
        path: 'output/copy.pptx',
        size: payload.length,
      });
      expect(download).toHaveBeenCalledWith('token', 'deck', {
        expectedVersion: 'v1',
        maxDownloadBytes: 10_000_000,
      });
      expect(await readFile(join(worktree, 'output/copy.pptx'))).toEqual(payload);
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });

  it('refuses traversal, links, oversized files, and concurrent replacement', async () => {
    const worktree = await createWorkspace();
    try {
      const { tool, download, create } = setup({ deck: file }, worktree);
      await writeFile(join(worktree, 'large'), '');
      await truncate(join(worktree, 'large'), 10_000_001);
      await symlink(tmpdir(), join(worktree, 'escape'));
      for (const path of ['../large', '/etc/hosts', 'escape/file'])
        await expect(tool.invoke(upload(path))).rejects.toThrow();
      await expect(tool.invoke(upload('large'))).rejects.toThrow('10 MB');
      await link(join(worktree, 'large'), join(worktree, 'hard-link'));
      await expect(tool.invoke(upload('hard-link'))).rejects.toThrow('hard-linked');
      expect(create).not.toHaveBeenCalled();
      await expect(tool.invoke(downloadTo('escape/drive-test.pptx'))).rejects.toThrow();
      download.mockRejectedValueOnce(new Error('interrupted'));
      await expect(tool.invoke(downloadTo('interrupted.pptx'))).rejects.toThrow('interrupted');
      download.mockResolvedValueOnce(new Uint8Array(10_000_001));
      await expect(tool.invoke(downloadTo('oversized.pptx'))).rejects.toThrow('10 MB');
      expect((await readdir(worktree)).sort()).toEqual(['escape', 'hard-link', 'large']);
      const results = await Promise.allSettled([
        tool.invoke(downloadTo('target')),
        tool.invoke(downloadTo('target')),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { message: 'Workspace download destination already exists' },
      });
      download.mockClear();
      await expect(tool.invoke(downloadTo('target'))).rejects.toThrow('already exists');
      expect(download).not.toHaveBeenCalled();
      expect(await readFile(join(worktree, 'target'), 'utf8')).toBe('hello');
      expect((await readdir(worktree)).sort()).toEqual(['escape', 'hard-link', 'large', 'target']);
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });

  it('leaves no destination when workspace write authorization is revoked before publication', async () => {
    const worktree = await createWorkspace();
    try {
      const mayWrite = vi
        .fn(async () => true)
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);
      const { tool, download } = setup({ deck: file }, worktree, mayWrite);
      await expect(tool.invoke(downloadTo('revoked.pptx'))).rejects.toThrow('permission');
      expect(download).toHaveBeenCalledOnce();
      expect(await readdir(worktree)).toEqual([]);
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });

  it('refuses to publish if transport is cancelled during the final workspace permission lookup', async () => {
    const worktree = await createWorkspace();
    const caller = new AbortController();
    try {
      const mayWrite = vi
        .fn(async () => true)
        .mockImplementationOnce(async () => true)
        .mockImplementationOnce(async () => {
          caller.abort(new Error('caller disconnected'));
          return true;
        });
      const { tool, download } = setup({ deck: file }, worktree, mayWrite);
      await expect(
        withProjectTransportAuthority(
          {
            projectId: 'p1',
            userId: 'user',
            projectDefault: true,
            containerGeneration: 'generation',
            signal: caller.signal,
            authorize: async () => {},
          },
          () => tool.invoke(downloadTo('cancelled.pptx')),
          { committedResult: true },
        ),
      ).rejects.toThrow('caller disconnected');
      expect(download).toHaveBeenCalledOnce();
      expect(await readdir(worktree)).toEqual([]);
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });

  it('checks Drive ancestry, read-only Drive access and workspace write authorization', async () => {
    const worktree = await createWorkspace();
    try {
      const outside = { ...file, id: 'elsewhere', parents: [] };
      const { tool, eventStore, download, create } = setup(
        { deck: file, elsewhere: outside },
        worktree,
      );
      eventStore.getProjectSettings.mockResolvedValue({
        googleDriveFolderId: 'root',
        googleDriveAccessMode: 'read-only',
      } as never);
      await expect(tool.invoke(upload('source.pptx'))).rejects.toThrow('read-only');
      await expect(
        tool.invoke({
          ...downloadTo('outside.pptx'),
          request: { ...downloadTo('outside.pptx').request, fileId: outside.id },
        }),
      ).rejects.toThrow('outside the linked');
      expect(create).not.toHaveBeenCalled();
      expect(download).not.toHaveBeenCalled();
      await expect(tool.invoke(downloadTo('allowed.pptx'))).resolves.toHaveProperty(
        'path',
        'allowed.pptx',
      );
      const denied = setup({ deck: file }, worktree, async () => false);
      await expect(denied.tool.invoke(downloadTo('denied.pptx'))).rejects.toThrow('permission');
      expect(denied.download).not.toHaveBeenCalled();
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });
});

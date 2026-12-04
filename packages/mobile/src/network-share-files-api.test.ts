import { describe, expect, it, vi } from 'vitest';
import { VerityClient } from './api.js';

const respond = (body: unknown) =>
  vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(body)));

const client = (transport: typeof fetch, upload?: typeof fetch) =>
  new VerityClient({
    baseUrl: 'https://example.test',
    fetch: transport,
    ...(upload ? { uploadFetch: upload } : {}),
  });

const sent = (transport: ReturnType<typeof respond>, index = 0) => {
  const [url, init] = transport.mock.calls[index]!;
  return {
    method: init?.method ?? 'GET',
    url: (url as string).replace('https://example.test', ''),
    body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : init?.body,
  };
};

const base = '/projects/p%2F1/network-shares/folders/f%201';

describe('network share file calls', () => {
  it('lists a folder and builds a download URL with paths encoded once', async () => {
    const transport = respond({
      path: 'Plän',
      entries: [{ name: 'a.md', kind: 'file', size: 3, path: 'Plän/a.md' }],
    });
    const verity = client(transport);
    await expect(verity.networkShares.listFolderEntries('p/1', 'f 1', 'Plän')).resolves.toEqual({
      path: 'Plän',
      entries: [{ name: 'a.md', kind: 'file', size: 3, path: 'Plän/a.md' }],
    });
    expect(sent(transport)).toEqual({
      method: 'GET',
      url: `${base}/entries?path=Pl%C3%A4n`,
      body: undefined,
    });
    expect(verity.networkShares.downloadUrl('p/1', 'f 1', 'a b.pdf')).toBe(
      `https://example.test${base}/download?path=a%20b.pdf`,
    );
  });

  it('reads text and sends the version back when saving an edit', async () => {
    const path = 'Docs/Ä.md';
    const original = { path, content: 'old', version: 'v1', size: 3 };
    const updated = { path, content: 'new', version: 'v2', size: 3 };
    const transport = respond(updated).mockResolvedValueOnce(Response.json(original));
    const shares = client(transport).networkShares;

    const text = await shares.readText('p/1', 'f 1', path);
    expect(text).toEqual(original);
    expect(sent(transport)).toEqual({
      method: 'GET',
      url: `${base}/content?path=Docs%2F%C3%84.md`,
      body: undefined,
    });
    await expect(shares.saveText('p/1', 'f 1', path, 'new', text.version)).resolves.toEqual(
      updated,
    );
    expect(sent(transport, 1)).toEqual({
      method: 'PUT',
      url: `${base}/content`,
      body: { path, content: 'new', expectedVersion: 'v1' },
    });
  });

  it('preserves the bytes of a downloaded file', async () => {
    const bytes = new Uint8Array([0, 255, 42]);
    const transport = respond(null).mockResolvedValueOnce(new Response(bytes));
    const file = await client(transport).networkShares.download('p/1', 'f 1', 'a b.pdf');

    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
    expect(sent(transport)).toEqual({
      method: 'GET',
      url: `${base}/download?path=a%20b.pdf`,
      body: undefined,
    });
  });

  it('sends changes as JSON and uploads through the upload transport', async () => {
    const transport = respond({ folderId: 'f2', path: 'x.md' });
    const upload = respond({ path: 'Docs/Ä.pdf' });
    const verity = client(transport, upload);
    await verity.networkShares.move('p/1', 'f 1', {
      path: 'a.md',
      kind: 'file',
      toPath: 'x.md',
      toFolderId: 'f2',
    });
    expect(sent(transport)).toEqual({
      method: 'POST',
      url: `${base}/move`,
      body: { path: 'a.md', kind: 'file', toPath: 'x.md', toFolderId: 'f2' },
    });
    await verity.networkShares.uploadFile('p/1', 'f 1', {
      parent: 'Docs',
      fileName: 'Ä.pdf',
      data: new Blob(['%PDF'], { type: 'application/pdf' }),
    });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(sent(upload).url).toBe(`${base}/files?path=Docs&name=%C3%84.pdf`);
  });
});

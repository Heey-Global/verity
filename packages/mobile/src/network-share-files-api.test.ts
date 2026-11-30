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
  it('lists a folder and reads text with the path encoded once', async () => {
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

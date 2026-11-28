import { expect, it, vi } from 'vitest';
import { VerityClient } from './api.js';
import { withJsonContentType } from './request-init.js';

function client() {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ content: [] }));
  return {
    fetch,
    client: new VerityClient({
      baseUrl: 'https://verity.example',
      getToken: () => 'paired-device',
      appVariant: 'production',
      fetch,
    }),
    // What reached the transport, as the native pinned fetch would forward it.
    sent: () => {
      const init = fetch.mock.calls.at(-1)?.[1];
      return { headers: init?.headers as Record<string, string>, body: init?.body };
    },
  };
}

it('delivers an MCP app call with its credential and a JSON content type', async () => {
  const { client: verity, sent } = client();
  const call = { name: 'get_document_preview', arguments: { id: 'd' } };
  await verity.callMcpAppTool('s', '00000000-0000-4000-8000-000000000001', call);
  // The pinned transport forwards exactly these headers; a missing type is the
  // production 415, a missing credential a 401.
  expect(sent()).toEqual({
    headers: expect.objectContaining({
      authorization: 'Bearer paired-device',
      'content-type': 'application/json',
      'x-verity-app-variant': 'production',
    }),
    body: JSON.stringify(call),
  });
});

it('types JSON bodies of calls that declare no content type themselves', async () => {
  const { client: verity, sent } = client();
  await verity.writeSharedKnowledgeFile('notes.md', 'text', 'v1').catch(() => undefined);
  expect(sent().headers['content-type']).toBe('application/json');
  expect(sent().headers.authorization).toBe('Bearer paired-device');
});

it('keeps an explicit content type and leaves non-string bodies alone', () => {
  const typed = { method: 'PUT', headers: { 'Content-Type': 'text/markdown' }, body: '# x' };
  expect(withJsonContentType(typed)).toBe(typed);
  const upload = { method: 'POST', body: new Blob(['x']) };
  expect(withJsonContentType(upload)).toBe(upload);
  const bare = { method: 'POST' };
  expect(withJsonContentType(bare)).toBe(bare);
});

it('keeps every header given as a Headers instance or as tuples', () => {
  for (const headers of [new Headers({ 'x-a': '1' }), [['x-a', '1']] as [string, string][]]) {
    expect(withJsonContentType({ method: 'POST', headers, body: '{}' }).headers).toEqual({
      'x-a': '1',
      'content-type': 'application/json',
    });
  }
});

it('adds the type to a plain record without renaming its headers', () => {
  expect(
    withJsonContentType({ method: 'PUT', headers: { 'If-Match': 'v1' }, body: '{}' }).headers,
  ).toEqual({ 'If-Match': 'v1', 'content-type': 'application/json' });
});

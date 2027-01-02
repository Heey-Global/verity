import { expect, it, vi } from 'vitest';
import { VerityApiError } from './api-error.js';
import { previewsClient } from './previews-api.js';

const answering = (body: unknown) => {
  const request = vi.fn(async () => new Response(JSON.stringify(body)));
  return { request, client: previewsClient(request, () => 'https://verity.example') };
};

it('tells a Server without previews from a session that is gone', async () => {
  const refusing = (message: string) =>
    previewsClient(
      () => Promise.reject(new VerityApiError(404, message)),
      () => '',
    );
  await expect(refusing('Not Found').listSessionPreviews('s1')).resolves.toBeNull();
  await expect(refusing('session not found').listSessionPreviews('s1')).rejects.toThrow();
});

it('refuses a start page that would leave the preview', async () => {
  const preview = { id: 'a', name: 'A', kind: 'website', path: null, serverId: 's', updatedAt: '' };
  const list = (startPage: string) =>
    answering({ previews: [{ ...preview, startPage }] }).client.listSessionPreviews('s1');
  await expect(list('/docs')).resolves.toHaveLength(1);
  await expect(list('//evil.example')).rejects.toThrow();
});

it('opens a page only at the single-use address of this Server', async () => {
  const ticket = 'a'.repeat(43);
  const { client, request } = answering({ path: `/preview-document?ticket=${ticket}` });
  await expect(client.createPreviewPageUrl('s/1', 'p1')).resolves.toBe(
    `https://verity.example/preview-document?ticket=${ticket}`,
  );
  expect(request).toHaveBeenCalledWith('/sessions/s%2F1/previews/p1/document', { method: 'POST' });
  await expect(
    answering({ path: 'https://evil.example' }).client.createPreviewPageUrl('s1', 'p1'),
  ).rejects.toThrow();
});

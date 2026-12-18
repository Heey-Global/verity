import { describe, expect, it, vi } from 'vitest';
import { VerityApiError, VerityClient } from './api.js';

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
  await expect(client.listSharedKnowledgeFiles('insights')).rejects.toMatchObject({
    status: 409,
    code: 'knowledgeUnavailable',
  });
});

it('keeps knowledge methods overridable on the client prototype', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      new Response(
        JSON.stringify({ root: 'shared', path: 'insights/a b', entries: [], truncated: false }),
        { status: 200 },
      ),
    );
  class CustomizedClient extends VerityClient {
    override async listSharedKnowledgeFiles(path?: string) {
      const listing = await super.listSharedKnowledgeFiles(path);
      return { ...listing, customized: true };
    }
  }
  const client = new CustomizedClient({ baseUrl: 'https://example.test', fetch: transport });
  expect(await client.listSharedKnowledgeFiles('insights/a b')).toMatchObject({ customized: true });
  expect(transport.mock.calls[0]?.[0]).toContain('/knowledge/shared/files?path=insights%2Fa%20b');
});

it('throws the facade error class from extracted knowledge requests', async () => {
  const client = new VerityClient({
    baseUrl: 'https://example.test',
    fetch: vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 })),
  });
  await expect(client.listSharedKnowledgeFiles()).rejects.toBeInstanceOf(VerityApiError);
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

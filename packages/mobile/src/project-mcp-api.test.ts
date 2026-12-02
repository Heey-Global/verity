import { expect, it, vi } from 'vitest';
import { projectMcpClient } from './project-mcp-api.js';

type Request = Parameters<typeof projectMcpClient>[0];
const json = (value: unknown) => new Response(JSON.stringify(value));

it('reads a project’s MCP switches and the servers the person’s turns may call', async () => {
  const request = vi.fn<Request>();
  const client = projectMcpClient(request);
  request
    .mockResolvedValueOnce(
      json({ bindings: [{ projectId: 'p/1', connectionId: 'docs', enabled: true }] }),
    )
    .mockResolvedValueOnce(json({ servers: [{ id: 'docs', name: 'Docs' }] }));

  await expect(client.listBindings('p/1')).resolves.toEqual([
    { projectId: 'p/1', connectionId: 'docs', enabled: true },
  ]);
  await expect(client.listServers('p/1')).resolves.toEqual([{ id: 'docs', name: 'Docs' }]);
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    '/projects/p%2F1/mcp-bindings',
    '/projects/p%2F1/mcp-servers',
  ]);
});

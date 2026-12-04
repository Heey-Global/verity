import { z } from 'zod';

import type { TransportRequestInit } from './api.js';

// A project's MCP servers as one person's turns see them. `VerityClient` carries
// these calls as `projectMcp` (docs/adr/0029-module-boundaries-and-file-size.md).

export const projectMcpBindingSchema = z.object({
  projectId: z.string(),
  connectionId: z.string(),
  enabled: z.boolean(),
});
export type ProjectMcpBinding = z.infer<typeof projectMcpBindingSchema>;

export const projectMcpServerSchema = z.object({ id: z.string(), name: z.string() });
export type ProjectMcpServer = z.infer<typeof projectMcpServerSchema>;

export function projectMcpClient(
  request: (path: string, init: TransportRequestInit) => Promise<Response>,
) {
  return {
    /** The project's switches for the signed-in person's own MCP connections. */
    async listBindings(projectId: string): Promise<ProjectMcpBinding[]> {
      const res = await request(`/projects/${encodeURIComponent(projectId)}/mcp-bindings`, {
        method: 'GET',
      });
      return z.object({ bindings: z.array(projectMcpBindingSchema) }).parse(await res.json())
        .bindings;
    },
    /** The project's MCP servers the signed-in person's own turns may call. */
    async listServers(projectId: string): Promise<ProjectMcpServer[]> {
      const res = await request(`/projects/${encodeURIComponent(projectId)}/mcp-servers`, {
        method: 'GET',
      });
      return z.object({ servers: z.array(projectMcpServerSchema) }).parse(await res.json()).servers;
    },
  };
}

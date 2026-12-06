import { z } from 'zod';
import { runtimeWindowSchema } from './runtime-diagnostics.js';

/**
 * The contract of `verity_docker` (ADR 0006 Amendment 2), apart from its executor in
 * `docker-tool.ts` so the gateway's tool table can load it without the executor's imports.
 */

/** A container name or ID; no path separators or query characters reach the daemon URL. */
const container = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u, 'Use a container name or ID');

export const dockerToolRequestSchema = z.discriminatedUnion('operation', [
  z
    .object({
      operation: z.literal('list_containers'),
      all: z.boolean().optional().describe('Include stopped containers'),
    })
    .strict(),
  z.object({ operation: z.literal('inspect_container'), container }).strict(),
  z
    .object({
      operation: z.literal('read_logs'),
      container,
      tail: z.number().int().min(1).max(1_000).optional().describe('Newest lines, default 200'),
      window: runtimeWindowSchema.optional(),
    })
    .strict(),
  z.object({ operation: z.literal('read_stats'), container }).strict(),
  z
    .object({
      operation: z.literal('list_events'),
      container: container.optional(),
      window: runtimeWindowSchema.optional(),
    })
    .strict(),
  z.object({ operation: z.literal('list_images') }).strict(),
  z.object({ operation: z.literal('list_volumes') }).strict(),
  z.object({ operation: z.literal('list_networks') }).strict(),
  z.object({ operation: z.literal('read_disk_usage') }).strict(),
]);
export type DockerToolRequest = z.infer<typeof dockerToolRequestSchema>;
export type DockerToolOperation = DockerToolRequest['operation'];

/**
 * Operations that only read daemon state, named one by one: a standing read grant covers
 * exactly these, so an operation added to the schema stays behind a card until it is listed.
 */
export const DOCKER_READ_OPERATIONS: ReadonlySet<DockerToolOperation> = new Set([
  'list_containers',
  'inspect_container',
  'read_logs',
  'read_stats',
  'list_events',
  'list_images',
  'list_volumes',
  'list_networks',
  'read_disk_usage',
]);

export const DOCKER_TOOL_DESCRIPTION =
  'Control only. Read Docker state on this host through fixed operations: list_containers, inspect_container, read_logs (newest tail lines, default 200, at most 1000, optional window {since,until} of at most 24 hours), read_stats (one sample), list_events (window defaults to the last hour), list_images, list_volumes, list_networks and read_disk_usage. Each call shows the operator an approval card. Results are projections: environment variables come back as names only, and recognised credentials in logs, commands and labels are replaced with [REDACTED]. Logs of project containers can contain session content. Output is capped; truncation is stated. There is no shell, no exec, no create, copy, prune or delete.';

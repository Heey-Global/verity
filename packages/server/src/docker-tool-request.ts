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
  z.object({ operation: z.literal('restart_container'), container }).strict(),
  z.object({ operation: z.literal('stop_container'), container }).strict(),
  z.object({ operation: z.literal('start_container'), container }).strict(),
  z
    .object({
      operation: z.literal('exec'),
      container,
      // An argument list, run without a shell unless the list itself names one; the card
      // shows it exactly as it will run.
      command: z
        .array(
          z
            .string()
            .min(1)
            .max(4_096)
            .refine((part) => !part.includes('\0'), 'Arguments cannot contain NUL'),
        )
        .min(1)
        .max(64)
        .describe('Program and arguments, e.g. ["df", "-h"]'),
      timeoutSeconds: z
        .number()
        .int()
        .min(1)
        .max(120)
        .optional()
        .describe('Stop waiting after this many seconds, default 30'),
    })
    .strict(),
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

/** Operations that change a container. Each one needs its own card; no grant covers them. */
export const DOCKER_CHANGE_OPERATIONS: ReadonlySet<DockerToolOperation> = new Set([
  'restart_container',
  'stop_container',
  'start_container',
  'exec',
]);

export const DOCKER_TOOL_DESCRIPTION =
  "Control only. Docker on this host through fixed operations. Reading: list_containers, inspect_container, read_logs (newest tail lines, default 200, at most 1000, optional window {since,until} of at most 24 hours), read_stats (one sample), list_events (window defaults to the last hour), list_images, list_volumes, list_networks and read_disk_usage. Changing (only where the Server holds the Docker socket): restart_container, stop_container, start_container, and exec with an argument list (no shell unless you name one, timeoutSeconds default 30, at most 120; on timeout Verity stops waiting but cannot stop the process). exec is refused, even when approved, in Verity's own services (database, connectors, updater, Runner) and in containers from which a command could reach stored secrets: those mounting the Safe's volumes (the Safe gateway and the Server), a .sock path, the host root, Docker's storage or a runtime directory, and privileged containers or those with host devices, capabilities or shared namespaces. Stopping the Server or the Safe gateway is refused; restart them instead. exec output can contain credentials from the container's environment that redaction does not recognise. Each call shows the operator an approval card; for reads, the operator can allow the rest of the session's reads at once, while every change keeps its own card. Results are projections: environment variables come back as names only, and recognised credentials in logs, exec output, commands and labels are replaced with [REDACTED]. Logs of project containers can contain session content. Output is capped; truncation is stated. There is no create, copy, prune or delete.";

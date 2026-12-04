import { constants } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { attachmentUploadSchema } from '@verity/events';
import { hydrateImageAttachments, imageReferenceSchema } from './image-references.js';
import { z } from 'zod';
import {
  isRunnerSupervisorBackend,
  type Backend,
  type RunnerSupervisorBackend,
} from './backend.js';
import { AcpClaudeBackend } from './acp-claude-backend.js';
import { AcpCodexBackend } from './acp-codex-backend.js';
import { AcpOpenCodeBackend } from './acp-opencode-backend.js';
import { createBrokerSpawner, TURN_CAPABILITY_ENV } from './broker-spawner.js';
import {
  gitAuthorEnv,
  isGitAuthor,
  UNSIGNED_COMMITS_ENV,
  unsignedCommitsConfig,
} from './git-author.js';
import { RunnerServer } from './runner-server.js';
import { resolveRunnerMcpServers } from './runner-mcp-servers.js';

const safeIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u);
const boundedString = (max: number): z.ZodString => z.string().max(max);
const httpMcpServerSchema = z.strictObject({
  name: boundedString(128).min(1),
  url: boundedString(4096)
    .min(1)
    .refine((value) => {
      if (value === 'verity-internal://mcp-proxy') return true;
      try {
        return ['http:', 'https:'].includes(new URL(value).protocol);
      } catch {
        return false;
      }
    }, 'MCP server URL must use HTTP'),
  headers: z
    .array(z.strictObject({ name: boundedString(256).min(1), value: boundedString(4096) }))
    .max(32),
});
const startTurnRequestSchema = z
  .strictObject({
    protocolVersion: z.literal(1),
    kind: z.literal('start-turn'),
    turnId: safeIdSchema,
    startCommandId: safeIdSchema,
    sessionId: safeIdSchema,
    backend: z.enum(['claude-acp', 'codex-acp', 'opencode-acp']),
    worktree: boundedString(4096).refine((value) => value.startsWith('/')),
    cwd: boundedString(4096).refine((value) => value.startsWith('/')),
    prompt: boundedString(1024 * 1024),
    attachments: z
      .array(z.union([imageReferenceSchema, attachmentUploadSchema.options[1]]))
      .max(20)
      .optional(),
    model: boundedString(256).optional(),
    steerable: z.boolean(),
    permissionControl: z.boolean(),
    appendSystemPrompt: boundedString(1024 * 1024).optional(),
    resumeSessionId: boundedString(256).optional(),
    permissionMode: boundedString(128).optional(),
    planning: z.literal(true).optional(),
    allowedTools: z.array(boundedString(4096)).max(256).optional(),
    disallowedTools: z.array(boundedString(4096)).max(256).optional(),
    toolless: z.boolean().optional(),
    gatewayToolsOnly: z.boolean().optional(),
    timeoutMs: z.number().int().min(1).max(86_400_000).optional(),
    trustedCliExecution: z.boolean().optional(),
    mcpGatewayToken: boundedString(512).min(1).optional(),
    mcpProxyToken: boundedString(512).min(1).optional(),
    /** The turn's badge (32 random bytes, base64url); see broker-spawner.ts. */
    turnCapability: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/u)
      .optional(),
    /** The person this turn's commits are authored by; see git-author.ts. */
    gitAuthor: z.unknown().refine(isGitAuthor, 'invalid git author').optional(),
    /** False when the turn's person has no signing key; see git-author.ts. */
    signCommits: z.literal(false).optional(),
    mcpServers: z.array(httpMcpServerSchema).max(16).optional(),
    sessionEnv: z
      .strictObject({
        VERITY_SESSION_BACKEND: boundedString(256).optional(),
        VERITY_SESSION_MODEL: boundedString(256).optional(),
        VERITY_SESSION_ID: boundedString(256).optional(),
        VERITY_SESSION_ACCOUNT: boundedString(256).optional(),
      })
      .optional(),
  })
  .superRefine((request, context) => {
    const worktree = resolve(request.worktree);
    const cwd = resolve(request.cwd);
    if (cwd !== worktree && !cwd.startsWith(`${worktree}/`)) {
      context.addIssue({ code: 'custom', message: 'cwd outside worktree', path: ['cwd'] });
    }
  });

type StartTurnRequest = z.infer<typeof startTurnRequestSchema>;

async function consumeStartRequest(path: string): Promise<StartTurnRequest> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stats = await handle.stat();
    const uid = process.getuid?.();
    if (!stats.isFile() || (uid !== undefined && stats.uid !== uid) || (stats.mode & 0o022) !== 0) {
      throw new Error('runner worker received an insecure request file');
    }
    if (stats.size > 16 * 1024 * 1024) {
      throw new Error('runner worker request exceeds size limit');
    }
    // Remove the pathname while retaining the verified inode. No later path lookup
    // can swap the request between validation and use.
    await unlink(path);
    const raw: unknown = JSON.parse(await handle.readFile('utf8'));
    return startTurnRequestSchema.parse(raw);
  } finally {
    await handle.close();
  }
}

const requestPath = process.argv[2];
const turnDir = process.env.VERITY_RUNNER_TURN_DIR;
if (requestPath === undefined || turnDir === undefined) {
  throw new Error('runner worker requires request path and turn directory');
}
const wireRequest = await consumeStartRequest(requestPath);
const request = {
  ...wireRequest,
  attachments: await hydrateImageAttachments(
    wireRequest.cwd,
    wireRequest.turnId,
    wireRequest.attachments,
  ),
};
if (!isRunnerSupervisorBackend(request.backend)) throw new Error('unsupported runner backend');
// The ACP SDK logs malformed wire messages verbatim through the global console.
// Those frames can contain prompts, tool inputs, or credentials. Keep diagnostics
// useful without ever copying dependency-controlled payloads to supervisor logs.
const originalConsoleError = console.error.bind(console);
const originalConsoleWarn = console.warn.bind(console);
console.error = (): void => originalConsoleError('runner worker dependency reported an error');
console.warn = (): void => originalConsoleWarn('runner worker dependency reported a warning');
if (
  request.trustedCliExecution === true &&
  request.backend !== 'claude-acp' &&
  request.backend !== 'codex-acp' &&
  request.backend !== 'opencode-acp'
) {
  throw new Error('trusted CLI execution requires a supported brokered-tool backend');
}
// Brokered tools are exposed only through the ACP MCP gateway — and, within ACP,
// only to the agents admitted to it. `opencode-acp` is one of them since ADR 0014
// Amendment 4, which is a decision about whose secrets it may spend and not a
// consequence of it speaking ACP. Both gates therefore still name their members
// rather than asking whether the transport is ACP: the two questions have the same
// answer today only because every current member was admitted one at a time. A
// fourth adapter arrives here refused until that decision is taken for it too.
if (
  request.mcpGatewayToken !== undefined &&
  request.backend !== 'claude-acp' &&
  request.backend !== 'codex-acp' &&
  request.backend !== 'opencode-acp'
) {
  throw new Error('the MCP gateway bearer is not supported by this runner backend');
}
// Validate independently of the client: this process trusts the request file only as
// far as it can re-check it. Anything outside the VERITY_SESSION_* allowlist would be
// an attempt to push Server-side environment across the Sandbox boundary.
if (request.sessionEnv !== undefined) {
  const entries = Object.entries(request.sessionEnv);
  if (
    entries.length > 8 ||
    entries.some(
      ([key, value]) =>
        ![
          'VERITY_SESSION_BACKEND',
          'VERITY_SESSION_MODEL',
          'VERITY_SESSION_ID',
          'VERITY_SESSION_ACCOUNT',
        ].includes(key) ||
        typeof value !== 'string' ||
        value.length > 256,
    )
  ) {
    throw new Error('runner worker received an unsupported session env');
  }
}
const mcpGatewayUrl = process.env.VERITY_MCP_GATEWAY_URL;
const usesInternalMcpProxy = request.mcpServers?.some(
  (server) => server.url === 'verity-internal://mcp-proxy',
);
// External MCP bindings are intentionally backend-neutral. Their separate proxy bearer
// proves only turn/project identity and does not expose the built-in Verity gateway or
// trusted CLI executor that `mcpGatewayToken` restricts to Claude/Codex above.
// A bearer is the Server's decision that this turn is entitled to brokered tools.
// Without a URL to redeem it against, the container is misprovisioned and no retry or
// prompt can recover. Fail closed instead of silently starting a tool-less agent;
// empty counts as absent, matching `supervisorWorkerEnv`.
if (
  (request.mcpGatewayToken !== undefined || usesInternalMcpProxy === true) &&
  (mcpGatewayUrl === undefined || mcpGatewayUrl === '')
) {
  throw new Error(
    'the MCP gateway bearer has no VERITY_MCP_GATEWAY_URL to redeem it against; the runner container was provisioned without the gateway URL',
  );
}
const mcpServers = resolveRunnerMcpServers({
  ...(request.mcpServers === undefined ? {} : { servers: request.mcpServers }),
  ...(request.mcpProxyToken === undefined ? {} : { proxyToken: request.mcpProxyToken }),
  ...(mcpGatewayUrl === undefined ? {} : { gatewayUrl: mcpGatewayUrl }),
});
const brokerSocket = process.env.VERITY_AGENT_SPAWN_BROKER_SOCKET;
if (brokerSocket === undefined) throw new Error('runner worker requires the agent spawn broker');
const backends: Readonly<Record<RunnerSupervisorBackend, () => Backend>> = {
  'claude-acp': () => new AcpClaudeBackend(),
  'codex-acp': () => new AcpCodexBackend(),
  'opencode-acp': () => new AcpOpenCodeBackend(),
};
const server = new RunnerServer(backends[request.backend]());
const turn = await server.run(join(turnDir, 'events.jsonl'), {
  turnId: request.turnId,
  controlCapability: request.startCommandId,
  controlSocketPath: join(turnDir, 'control.sock'),
  exclusiveEventFile: true,
  terminalizeErrors: true,
  worktree: request.worktree,
  cwd: request.cwd,
  prompt: request.prompt,
  storeSessionId: request.sessionId,
  // Hydrated image attachments ride the backend's prompt path as one image content
  // block per upload. Omitted entirely when absent so an attachment-free turn is
  // unchanged.
  ...(request.attachments !== undefined ? { attachments: request.attachments } : {}),
  ...(request.model !== undefined ? { model: request.model } : {}),
  steerable: request.steerable,
  permissionControl: request.permissionControl,
  ...(request.appendSystemPrompt !== undefined
    ? { appendSystemPrompt: request.appendSystemPrompt }
    : {}),
  ...(request.resumeSessionId !== undefined ? { resumeSessionId: request.resumeSessionId } : {}),
  ...(request.permissionMode !== undefined ? { permissionMode: request.permissionMode } : {}),
  ...(request.planning === true ? { planning: true } : {}),
  ...(request.allowedTools !== undefined ? { allowedTools: request.allowedTools } : {}),
  ...(request.disallowedTools !== undefined ? { disallowedTools: request.disallowedTools } : {}),
  ...(request.toolless === true ? { toolless: true } : {}),
  ...(request.gatewayToolsOnly === true ? { gatewayToolsOnly: true } : {}),
  ...(mcpServers !== undefined ? { mcpServers } : {}),
  ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
  // The Sandbox's own environment stays the base; only Verity's per-turn runtime
  // context is layered on, so in-Sandbox helpers resolve this turn's backend/model.
  env: {
    ...process.env,
    ...request.sessionEnv,
    ...(process.env.VERITY_CONTROL_MEMORY_URL !== undefined && request.mcpGatewayToken !== undefined
      ? { VERITY_CONTROL_MEMORY_TOKEN: request.mcpGatewayToken }
      : {}),
    // Set last so the container's ambient environment can never supply another one.
    ...(request.turnCapability !== undefined
      ? { [TURN_CAPABILITY_ENV]: request.turnCapability }
      : { [TURN_CAPABILITY_ENV]: undefined }),
    // Likewise: only this turn's own author, never one ambient in the container.
    ...gitAuthorEnv(request.gitAuthor),
    ...(request.signCommits === false
      ? { [UNSIGNED_COMMITS_ENV]: '1', ...unsignedCommitsConfig(process.env) }
      : { [UNSIGNED_COMMITS_ENV]: undefined }),
  },
  // The gateway URL is the Sandbox's view of the Server's project-bound broker; it is
  // provisioned into the container, never carried by the request. A bearer without a
  // URL was refused above, so this condition can no longer make a turn run tool-less.
  ...(request.mcpGatewayToken !== undefined && mcpGatewayUrl !== undefined
    ? { mcpGateway: { url: mcpGatewayUrl, token: request.mcpGatewayToken } }
    : {}),
  spawner: createBrokerSpawner(brokerSocket, true),
});
const result = await turn.result;
process.exitCode = result.exitCode;

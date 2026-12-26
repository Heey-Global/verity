import { constants as osConstants } from 'node:os';
import * as acp from '@agentclientprotocol/sdk/unstable';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type {
  ContentBlock,
  McpServer,
  NewSessionResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionUpdate,
} from '@agentclientprotocol/sdk/unstable';
import { planningToolName, type AgentEvent, type Usage } from '@verity/events';
import type { PermissionDecision, PermissionRequest } from './index.js';
import type {
  RunResult,
  RunTurnOptions,
  SpawnedProcess,
  SteerMessage,
} from './backend-contract.js';
import { isExplicitPreExecutionRejection, isUsageLimitError } from './backend-contract.js';
import {
  AcpEventAdapter,
  AcpTextStream,
  parentToolId,
  toolName,
  type AcpEventAdapterOptions,
} from './acp-adapter.js';
import { redactProcessStderr } from '@verity/store';
import { SessionWriter } from './ingest.js';
import {
  BACKGROUND_HOLD_MAX_MS,
  BACKGROUND_HOLD_TASK_ID,
  BACKGROUND_QUIET_MS,
  BackgroundWork,
  type BackgroundHoldOutcome,
} from './background-work.js';
import { assertSafeArgs, nodeSpawner } from './runner.js';

const ZERO_USAGE: Usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
};

/**
 * SIGTERM → SIGKILL grace for the AGENT process. Every kill in this file used to be a
 * bare SIGTERM with no escalation anywhere behind it, so an adapter wedged past its own
 * signal handler kept the turn's process — and everything it had spawned — alive until
 * some outer teardown happened to reach it. Deliberately longer than the escaped-subtree
 * grace in `process-tree.ts`: the agent still has a transcript to flush, a tool tree
 * whose turn is already over does not.
 */
const AGENT_KILL_ESCALATION_MS = 5_000;

/**
 * How long timeout cancellation is given before the process boundary is used
 * instead. Explicit user cancellation terminates the process immediately.
 * Unlike {@link AGENT_KILL_ESCALATION_MS}, this waits for an adapter still
 * answering JSON-RPC rather than a process already signalled.
 */
const COOPERATIVE_CANCEL_TIMEOUT_MS = 5_000;

/**
 * Agents already signalled, so the second call for one turn is a no-op. A cancel kills
 * the adapter and the `finally` kills it again on the way out; without this the wedged
 * adapter the escalation exists for would collect one escalation timer per call.
 */
const killedAgents = new WeakSet<SpawnedProcess>();

/**
 * Terminate the agent and its escaped tool processes through {@link nodeSpawner}.
 * Explicit Stop uses SIGKILL immediately; ordinary teardown allows SIGTERM grace.
 * The escalation timer is unref'd and cleared on exit, so a normally-settling turn neither waits on it nor
 * holds the event loop open. Single-shot per child: the first call's escalation stands.
 */
function killAgent(child: SpawnedProcess, immediate = false): void {
  if (killedAgents.has(child) && !immediate) return;
  killedAgents.add(child);
  try {
    child.kill(immediate ? 'SIGKILL' : 'SIGTERM');
    if (immediate) return;
  } catch {
    // A pluggable/remote spawner can lose its channel while the process remains alive.
    // Keep scheduling the independent hard-kill attempt below.
  }
  // Guarded: `Spawner` is a pluggable seam, and this call is the one that runs detached
  // in a timer. A throwing `kill` — a remote runner client whose channel has closed, a
  // test double — would otherwise leave the process with an uncaught exception rather
  // than a failed teardown.
  const escalation = setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      // Nothing left to escalate to.
    }
  }, AGENT_KILL_ESCALATION_MS);
  escalation.unref?.();
  // Cleared on a SETTLED exit only. A rejected `exited` is a statement about the channel
  // — a runner client that lost its socket — not about the process, which may well still
  // be running: exactly the case the escalation exists for. The rejection is still
  // observed so it never surfaces as an unhandled one.
  void child.exited.then(
    () => clearTimeout(escalation),
    () => undefined,
  );
}

/**
 * ACP's `resourceNotFound` JSON-RPC code — the one answer to `session/load` that
 * is a statement about the conversation rather than about the agent's current
 * condition. Spelled out here because the SDK exports the constructors
 * (`RequestError.resourceNotFound()`) but not the numbers.
 */
const RESOURCE_NOT_FOUND = -32002;

/** The live agent session, handed to a profile once `session/new` or
 *  `session/load` has answered and before the first prompt is sent. */
export interface AcpSessionSetup {
  readonly sessionId: string;
  /** The agent's own answer, including its `modes` and (codex-acp) `models`. */
  readonly session: NewSessionResponse;
  /** JSON-RPC escape hatch — ACP extension methods are agent-specific and carry
   *  no SDK types (`session/set_model`, `_session/steering`). */
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  /** Persist an operator-facing transcript note without failing the turn. */
  notice(text: string): Promise<void>;
}

/** Everything that differs between the ACP agents Verity drives. The turn loop
 *  itself — streaming, permissions, persist-before-publish ordering, steering,
 *  cancellation and the abort-vs-crash status rules — is shared. */
export interface AcpBackendProfile {
  /** Executable the spawn broker launches when the caller names none. */
  readonly defaultCommand: string;
  /** `telemetry.backend` on the turn's `result` event. */
  readonly telemetryBackend: string;
  /** Raised when a resume is asked for but the agent cannot load sessions. */
  readonly loadSessionUnsupported: string;
  readonly clientCapabilitiesMeta?: Record<string, unknown> | undefined;
  /** This adapter is known to accept HTTP MCP descriptors when it omits the
   * optional capability object from `initialize`. An explicit `http: false`
   * still wins. */
  readonly httpMcpWhenUnspecified?: boolean | undefined;
  readonly adapter?: AcpEventAdapterOptions | undefined;
  /** The agent enforces {@link RunTurnOptions.toolless} through `sessionMeta`. */
  readonly enforcesToolless?: boolean | undefined;
  /** The profile enforces {@link RunTurnOptions.gatewayToolsOnly} via metadata or broker policy. */
  readonly enforcesGatewayToolsOnly?: boolean | undefined;
  /** Native tool restrictions are installed by the spawn broker, not ACP metadata. */
  readonly gatewayToolsViaBroker?: boolean | undefined;
  /** An answered `session/load` error that, besides `resourceNotFound`, names a
   *  conversation the agent does not have — for an adapter that reports it some
   *  other way. Only for answers that are about the conversation itself. */
  readonly isMissingSession?:
    ((error: acp.RequestError, requestedSessionId: string) => boolean) | undefined;
  /** `_meta` sent with `session/new` and `session/load`. */
  sessionMeta(opts: RunTurnOptions): Record<string, unknown> | Promise<Record<string, unknown>>;
  /** Model recorded on the `session` event when the turn names none. */
  defaultModelLabel(opts: RunTurnOptions): string;
  /** The turn's prompt text — the hook for agents with no system-prompt field. */
  promptText(opts: RunTurnOptions): string;
  /** The permission posture this turn runs in, when the profile pins one. The
   *  shared turn loop applies it once the session answers, keeps the session in
   *  it when the agent switches modes mid-turn, and prefers it when a
   *  mode-carrying permission request asks which posture an approval implies.
   *  Agents that do not advertise the mode keep their own clamped current mode. */
  sessionMode?(opts: RunTurnOptions): string | undefined;
  /** The profile verifies restrictive planning through configureSession instead. */
  readonly planningViaConfig?: boolean;
  /** The one tool whose approval legitimately also picks a permission posture
   *  (Claude's `ExitPlanMode`). Profiles that name none never have a permission
   *  request read as a posture, whatever its options look like. */
  readonly modePickerTool?: string | undefined;
  /** Every permission posture this profile may be spawned in — the §5b invariant,
   *  scoped to one agent's vocabulary. ACP modes are per-agent (Claude's `plan`
   *  means nothing to Codex, Codex's workspace modes mean nothing to Claude), so
   *  the shared turn loop cannot hold one list for all of them. A profile that
   *  declares none is not checked here, exactly as before ADR 0012.
   *
   *  REQUIRED of any profile whose {@link sessionMode} reads `opts.permissionMode`:
   *  that is the path by which a caller-supplied string becomes the session's mode,
   *  and this list is the only thing bounding it. Declaring none is safe only while
   *  the profile pins its mode itself — as the Codex one does, ignoring the option
   *  and returning a constant — because then no caller value reaches `session/set_mode`
   *  at all. `acp-codex-backend.test.ts` pins that, so a profile that starts honoring
   *  the option without stating a vocabulary fails a test rather than opening a hole.
   *
   *  Required PROPERTY (`| undefined`, not `?:`), for the same reason the matching
   *  parameter of {@link assertSafeArgs} is: optional here would let a new profile
   *  opt out of the mode check by saying nothing, which is indistinguishable from
   *  having thought about it. Spelling `undefined` is a claim — "this profile pins
   *  its own mode" — and the compiler makes every author state one. */
  readonly permissionModes: readonly string[] | undefined;
  /** Keep the turn — and with it the agent process — open after the prompt
   *  answers while the agent reports background work through lifecycle metadata
   *  (see `background-work.ts`). Background tasks run inside the agent process,
   *  so ending the turn early would kill them along with the follow-up the agent
   *  starts when they report back. */
  readonly holdsForBackgroundWork?: boolean | undefined;
  configureSession?(setup: AcpSessionSetup, opts: RunTurnOptions): Promise<void>;
}

const MAX_ACP_FRAME_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_FRAME_BYTES = 64 * 1024 * 1024;

// codex-acp repeats generated image bytes in content and rawOutput; a normal
// image can exceed the ACP frame limit before the event adapter sees it.
async function externalizeImageFrame(line: string, worktree: string): Promise<string> {
  const frame = JSON.parse(line) as Record<string, unknown>;
  const params = frame['params'] as Record<string, unknown> | undefined;
  const update = params?.['update'] as Record<string, unknown> | undefined;
  const content = update?.['content'];
  const rawOutput = update?.['rawOutput'] as Record<string, unknown> | undefined;
  if (
    frame['method'] !== 'session/update' ||
    !Array.isArray(content) ||
    typeof rawOutput?.['result'] !== 'string'
  )
    throw new Error('ACP frame is too large');
  const image = content.find((entry: unknown) => {
    const block = (entry as Record<string, unknown>)?.['content'] as
      Record<string, unknown> | undefined;
    return (
      block?.['type'] === 'image' &&
      block['mimeType'] === 'image/png' &&
      block['data'] === rawOutput['result']
    );
  }) as Record<string, unknown> | undefined;
  const encoded = rawOutput['result'];
  if (!image || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('ACP frame is too large');
  const bytes = Buffer.from(encoded, 'base64');
  if (
    bytes.toString('base64') !== encoded ||
    !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  )
    throw new Error('ACP frame is too large');
  const id = createHash('sha256').update(bytes).digest('hex');
  const directory = join(worktree, '.agents', 'generated-images');
  const agentDirectory = join(worktree, '.agents');
  for (const path of [agentDirectory, directory]) {
    try {
      await mkdir(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (!(await lstat(path)).isDirectory())
      throw new Error('ACP image directory is not a directory');
  }
  const [realWorktree, realDirectory] = await Promise.all([
    realpath(worktree),
    realpath(directory),
  ]);
  if (!realDirectory.startsWith(`${realWorktree}${sep}`))
    throw new Error('ACP image directory escapes the worktree');
  const path = join(directory, `${id}.png`);
  await writeFile(path, bytes, { flag: 'wx' }).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
    const stat = await lstat(path);
    if (!stat.isFile() || !(await readFile(path)).equals(bytes))
      throw new Error('ACP image file collision');
  });
  image['content'] = { type: 'resource_link', name: `${id}.png`, uri: path };
  rawOutput['result'] = path;
  rawOutput['savedPath'] = path;
  const reduced = JSON.stringify(frame);
  if (Buffer.byteLength(reduced) > MAX_ACP_FRAME_BYTES) throw new Error('ACP frame is too large');
  return reduced;
}

function processStream(process: SpawnedProcess, worktree: string): acp.Stream {
  if (process.writeStdin === undefined) throw new Error('ACP agent requires writable stdin');
  const encoder = new TextEncoder();
  const stdinDecoder = new TextDecoder();
  const iterator = process.stdout[Symbol.asyncIterator]();
  let buffered = '';
  return acp.ndJsonStream(
    new WritableStream<Uint8Array>({
      write(chunk) {
        if (!process.writeStdin?.(stdinDecoder.decode(chunk, { stream: true }))) {
          throw new Error('ACP agent stdin closed');
        }
      },
      close() {
        const tail = stdinDecoder.decode();
        if (tail !== '' && !process.writeStdin?.(tail)) {
          throw new Error('ACP agent stdin closed');
        }
        process.closeStdin?.();
      },
    }),
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        while (true) {
          const newline = buffered.indexOf('\n');
          if (newline >= 0) {
            let line = buffered.slice(0, newline).replace(/\r$/u, '');
            buffered = buffered.slice(newline + 1);
            if (Buffer.byteLength(line) > MAX_ACP_FRAME_BYTES) {
              if (Buffer.byteLength(line) > MAX_IMAGE_FRAME_BYTES)
                throw new Error('ACP frame is too large');
              line = await externalizeImageFrame(line, worktree);
            }
            try {
              JSON.parse(line);
            } catch {
              // Never include the agent-controlled frame in the error: malformed
              // output may contain credentials or prompt data.
              throw new Error('ACP agent returned malformed JSON');
            }
            controller.enqueue(encoder.encode(`${line}\n`));
            return;
          }
          if (Buffer.byteLength(buffered) > MAX_IMAGE_FRAME_BYTES)
            throw new Error('ACP frame is too large');
          const next = await iterator.next();
          if (next.done) {
            if (buffered.length === 0) controller.close();
            else throw new Error('ACP agent returned an incomplete JSON frame');
            return;
          }
          buffered += next.value;
        }
      },
      async cancel() {
        await iterator.return?.();
      },
    }),
  );
}

/** The reason codex-acp gives for -32603 ("Internal error") travels only in the
 *  error's `data.details`; its stderr stays empty. Without the details the operator
 *  sees a bare "Internal error" and the failure cannot be told apart from any other. */
const MAX_ACP_ERROR_DETAILS = 1_000;

function acpErrorMessage(error: unknown, env: NodeJS.ProcessEnv): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!(error instanceof acp.RequestError)) return message;
  const details = (error.data as { details?: unknown } | null | undefined)?.details;
  if (typeof details !== 'string' || details.trim() === '' || message.includes(details)) {
    return message;
  }
  return `${message}: ${redactProcessStderr(details.trim(), env).slice(0, MAX_ACP_ERROR_DETAILS)}`;
}

/** Turn and steer attachments share one shape, so one signature serves both. */
function imageBlocks(attachments: RunTurnOptions['attachments']): ContentBlock[] {
  return (attachments ?? [])
    .filter((attachment) => attachment.kind === 'image')
    .flatMap((attachment): ContentBlock[] => {
      const attachmentId = createHash('sha256')
        .update(Buffer.from(attachment.data, 'base64'))
        .digest('hex');
      return [
        {
          type: 'text',
          text: `Verity session attachment ID for the following image: ${attachmentId}`,
        },
        { type: 'image', mimeType: attachment.mediaType, data: attachment.data },
      ];
    });
}

/** Verity's system directives, prefixed onto the prompt. The ACP agents other than
 *  Claude expose no system-prompt channel at all, so this is the only way their
 *  turns receive the directives — hence a shared helper rather than one per
 *  profile. Claude does have the channel and must NOT use this. */
export function promptWithSystemDirectives(opts: RunTurnOptions): string {
  const prompt = opts.prompt ?? '';
  if (opts.appendSystemPrompt === undefined || opts.appendSystemPrompt.trim().length === 0) {
    return prompt;
  }
  return `${opts.appendSystemPrompt}\n\n${prompt}`;
}

/** What a turn is told when it was entitled to brokered Verity tools but the
 * adapter could not be handed them. Exported so both profile tests can assert
 * the exact text delivered through their different system-prompt channels. */
export const GATEWAY_UNAVAILABLE_DIRECTIVE = `## Brokered Verity tools unavailable

This turn started without the Verity MCP gateway because this agent adapter does not advertise HTTP MCP support. Tools such as \`verity_http_request\`, \`verity_secret_run\`, and the control-plane session tools are absent for this turn only. Report this reason when a request needs one of them; do not look for a substitute credential, socket, or CLI, and do not claim only that a tool is missing.`;

const MCP_SERVERS_UNAVAILABLE_DIRECTIVE = `## Configured MCP connections unavailable

This turn started without the project’s configured MCP connections because this agent adapter does not advertise HTTP MCP support. Report this reason when the request needs one of those connections; do not silently continue as if their tools were available.`;

/** Fold a Verity directive into the caller's existing system prompt rather than
 * replacing it and trading one silent loss for another. */
function withSystemDirective(opts: RunTurnOptions, directive: string): RunTurnOptions {
  const existing = opts.appendSystemPrompt;
  return {
    ...opts,
    appendSystemPrompt:
      existing === undefined || existing.trim().length === 0
        ? directive
        : `${existing}\n\n${directive}`,
  };
}

function promptBlocks(opts: RunTurnOptions, profile: AcpBackendProfile): ContentBlock[] {
  return [{ type: 'text', text: profile.promptText(opts) }, ...imageBlocks(opts.attachments)];
}

/**
 * Per-turn token counts an Agent attaches to its `session/prompt` result.
 *
 * ACP SDK 2.16 removed this unstable field from `PromptResponse` in favour of `token_usage`
 * session updates, which an Agent sends only to a Client that advertises
 * `session.tokenUsage`. The pinned Agents still report usage here, and the SDK does not
 * validate prompt results, so the field reaches Verity unchanged and is read from the wire.
 */
interface PromptResultUsage {
  readonly inputTokens?: number | null;
  readonly outputTokens?: number | null;
  readonly cachedReadTokens?: number | null;
  readonly cachedWriteTokens?: number | null;
}

function usage(result: acp.PromptResponse): Usage {
  const value = (result as { readonly usage?: PromptResultUsage | null }).usage;
  if (value === null || value === undefined) return ZERO_USAGE;
  return {
    inputTokens: value.inputTokens ?? 0,
    outputTokens: value.outputTokens ?? 0,
    cacheReadTokens: value.cachedReadTokens ?? 0,
    cacheCreationTokens: value.cachedWriteTokens ?? 0,
  };
}

function recordInput(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Whether this request picks a permission posture rather than approving a
 *  single tool call. Two conditions, both required. It has to come from the
 *  profile's mode-picking tool — the name the approval card showed, so the
 *  request Verity reads as a posture is the one the operator answered as a
 *  plan. And EVERY option has to name one of the session's own modes: an
 *  ordinary request offers opaque ids (`allow`, `allow_always`, `reject`) that
 *  no mode answers to, so it is never read as a posture however its ids are
 *  spelled.
 *
 *  Neither condition authenticates anything — over ACP the agent writes both
 *  the option ids and the tool name. What they buy is that an approval can only
 *  carry a posture (and with it the durable `allow_always` a plan approval
 *  offers) when the card the operator saw named the plan tool. An approval for
 *  `Bash` cannot become one. */
function isModePicker(
  request: RequestPermissionRequest,
  sessionModes: ReadonlySet<string>,
  tool: string,
  pickerTool: string | undefined,
): boolean {
  return (
    pickerTool !== undefined &&
    tool === pickerTool &&
    request.options.length > 0 &&
    request.options.every((candidate) => sessionModes.has(candidate.optionId))
  );
}

function permissionOption(
  request: RequestPermissionRequest,
  decision: PermissionDecision,
  preferredMode: string | undefined,
  modePicker: boolean,
): RequestPermissionResponse {
  // ACP v1 permission outcomes cannot carry Claude's edited tool input. Never
  // turn an edited approval into execution of the original, now-rejected input.
  if (decision.behavior !== 'allow' || decision.updatedInput !== undefined) {
    const reject = request.options.find((candidate) => candidate.kind === 'reject_once');
    if (reject === undefined) return { outcome: { outcome: 'cancelled' } };
    return { outcome: { outcome: 'selected', optionId: reject.optionId } };
  }
  // A mode-carrying request — Claude's `ExitPlanMode` — offers one allow option
  // per permission posture, so approving the plan also PICKS the mode the rest
  // of the turn runs in. Verity's card is a plain allow/deny, and its plain
  // `allow_once` there is "yes, and approve every edit by hand": it silently
  // drops the session out of the configured mode and turns the rest of the turn
  // into a prompt per edit. Prefer the option that keeps the posture Verity set.
  // A posture Verity cannot approve INTO — `plan` is offered as the "no, keep
  // planning" reject — has no allow option here; fall back to `allow_once`,
  // which is the agent's own default for the choice.
  //
  // Only a mode picker is read that way, so an ordinary request's
  // `allow_always` — a durable grant Verity deliberately keeps for itself —
  // stays out of reach.
  const preferred =
    preferredMode === undefined || !modePicker
      ? undefined
      : request.options.find(
          (candidate) =>
            candidate.optionId === preferredMode &&
            (candidate.kind === 'allow_once' || candidate.kind === 'allow_always'),
        );
  const option = preferred ?? request.options.find((candidate) => candidate.kind === 'allow_once');
  if (option === undefined) return { outcome: { outcome: 'cancelled' } };
  return { outcome: { outcome: 'selected', optionId: option.optionId } };
}

/** How long a turn whose prompt has answered waits for an in-flight
 *  `session/set_mode` to settle before finishing without it. */
const MODE_SETTLE_MS = 2_000;

/** How many times that wait re-samples the restore chain. A drift announced
 *  while the previous pull-back was settling queues another one behind it, and
 *  the tail sampled before it is already stale — but an agent that keeps
 *  switching modes must not hold the turn open by the pass. */
const MODE_SETTLE_PASSES = 3;

/** Wait for `work` to settle, but never longer than {@link MODE_SETTLE_MS}.
 *  Answers whether it settled — giving up on it is itself worth reporting. The
 *  timer is unref'd so a turn that gives up does not hold the process. */
async function settled(work: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), MODE_SETTLE_MS);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function permissionRequest(request: RequestPermissionRequest, name: string): PermissionRequest {
  return {
    requestId: request.toolCall.toolCallId,
    toolUseId: request.toolCall.toolCallId,
    toolName: name,
    input: recordInput(request.toolCall.rawInput),
  };
}

function formatHoldLimit(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000} h`;
  if (ms % 60_000 === 0) return `${ms / 60_000} min`;
  return `${Math.ceil(ms / 1000)} s`;
}

async function writeAll(writer: SessionWriter, events: readonly AgentEvent[]): Promise<void> {
  for (const event of events) await writer.write(event);
}

/** Session updates that mean the AGENT has produced something for the running
 *  turn — prose, reasoning, a plan, or a tool call. Anything else (a replayed or
 *  echoed `user_message_chunk`, a mode announcement) leaves the turn still
 *  holding no assistant message, which is exactly the state steering must not
 *  inject into. Used to arm the steering channel; see `turnHasAgentContent`.
 *
 *  All three `plan*` variants count: a turn that mutates or clears a plan
 *  carried over from an earlier turn has done agent work just as much as one
 *  that emits a fresh `plan`, and arming on only the first would leave such a
 *  turn permanently unsteerable. */
function isAgentContent(update: SessionUpdate): boolean {
  return (
    update.sessionUpdate === 'agent_message_chunk' ||
    update.sessionUpdate === 'agent_thought_chunk' ||
    update.sessionUpdate === 'tool_call' ||
    update.sessionUpdate === 'tool_call_update' ||
    update.sessionUpdate === 'plan' ||
    update.sessionUpdate === 'plan_update' ||
    update.sessionUpdate === 'plan_removed'
  );
}

function assertProfilePermissionMode(profile: AcpBackendProfile, value: string | undefined): void {
  if (value === undefined || profile.permissionModes === undefined) return;
  if (!profile.permissionModes.includes(value)) {
    throw new Error(
      `refusing to spawn ${profile.telemetryBackend} with permission mode '${value}' (§5b invariant)`,
    );
  }
}

/** One Verity turn over stable ACP v1. The ACP agent is still launched through
 * Verity's Spawner, so the sandbox spawn broker remains the credential and
 * process boundary regardless of which agent the profile selects. */
export async function runAcpTurn(
  opts: RunTurnOptions,
  profile: AcpBackendProfile,
): Promise<RunResult> {
  const spawner = opts.spawner ?? nodeSpawner;
  const args = opts.extraArgs ?? [];
  // The §5b permission-posture invariant used to be asserted by the native Claude
  // runner on the whole argv it built, which included the resolved `--permission-mode`.
  // That runner is gone (ADR 0012) and ACP splits the same posture across two inputs,
  // so both are checked here rather than only the one that still looks like argv:
  // `extraArgs` is the only argv a caller can put in front of an ACP agent, and
  // `permissionMode` is what the profile turns into the session's mode.
  //
  // The upstream bounds — `ALLOWED_PERMISSION_MODES` on the turns API (`server.ts`)
  // and on project config (`embedded.ts`) — do not make this redundant. A turn also
  // reaches a backend from inside the Sandbox, where `runner-worker-entry.ts` builds
  // `RunTurnOptions` from a supervisor start-turn request and forwards
  // `permissionMode` as a bare string. This is the spawn-time seam every one of those
  // paths passes through, which is exactly where §5b wants the invariant.
  //
  // Both are checked against the PROFILE's vocabulary, not the turns API's. That
  // allowlist is what an operator may ask for, while a mode can also be set internally
  // for a turn no operator drives — `Conductor.query` pins `dontAsk` so a meta query
  // cannot stall on a prompt nobody is there to answer. Holding the API list here would
  // reject that turn, and would impose Claude's modes on every other ACP agent besides:
  // this is the SHARED loop, so a Codex turn passing a Codex mode comes through here too.
  // What stays agent-agnostic is the flag scan inside `assertSafeArgs`, which every
  // profile gets whether or not it states a vocabulary — `--dangerously-*` is the same
  // request in any agent.
  assertSafeArgs(args, profile.permissionModes);
  assertProfilePermissionMode(profile, opts.permissionMode);
  if (opts.toolless === true && profile.enforcesToolless !== true) {
    throw new Error(`${profile.telemetryBackend} cannot run a turn without tools`);
  }
  if (opts.gatewayToolsOnly === true && profile.enforcesGatewayToolsOnly !== true) {
    throw new Error(`${profile.telemetryBackend} cannot run a turn limited to Verity tools`);
  }
  const spawn = (): SpawnedProcess =>
    spawner(opts.command ?? profile.defaultCommand, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      keepStdinOpen: true,
      ...(opts.planning === true ? { planning: true } : {}),
      ...(opts.gatewayToolsOnly === true && profile.gatewayToolsViaBroker === true
        ? {
            gatewayToolsOnly: true,
            ...(opts.model !== undefined ? { gatewayToolsModel: opts.model } : {}),
          }
        : {}),
    });
  let child = spawn();
  const startupRecoveryDeadline = Date.now() + 16 * 60_000;
  let stopped = false;
  let wakeRetry: (() => void) | undefined;
  const writer = new SessionWriter(
    opts.store,
    { bus: opts.bus, onSession: opts.onSession, turnId: opts.turnId },
    opts.storeSessionId,
  );
  const metaNamespace = profile.adapter?.metaNamespace;
  const adapter = new AcpEventAdapter(profile.adapter ?? {});
  // A store-visible transcript exists for this turn from the start when we are
  // resuming one, and from `session/new` onwards otherwise. Gates whether a
  // failure is worth an `error` row — NOT what this run reports as its bind.
  let sessionId = opts.resumeSessionId;
  // The conversation the adapter actually opened, and the only id this run
  // reports back. Set once `session/new` or `session/load` has ANSWERED, never
  // optimistically from `opts.resumeSessionId`: a load the adapter refused must
  // report NO id, because reporting the one we tried would invite the conductor
  // to re-pin the session to the dead pointer that just failed.
  let boundSessionId: string | undefined;
  // The agent answered `session/load` with an error: it does not have the
  // conversation this session is bound to. Reported as {@link RunResult.staleResume}
  // so the conductor can drop the binding and start cold instead of re-resuming a
  // pointer that will be refused again on every future turn.
  let loadRefused = false;
  let diagnosticPhase: 'spawn' | 'initialize' | 'session_load' | 'session_new' | 'prompt' = 'spawn';
  const isInitializing = (): boolean => diagnosticPhase === 'initialize';
  let promptDispatched = false;
  const isPrompting = (): boolean => promptDispatched;
  const topLevelText = new AcpTextStream();
  const capacityMessage = 'Selected model is at capacity. Please try a different model.';
  let capacityText = '';
  let capacityProse = false;
  let capacityFailure = false;
  let updateTail: Promise<void> = Promise.resolve();
  let updateError: unknown;
  let aborted = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let cancelKillTimer: ReturnType<typeof setTimeout> | undefined;
  let cancelSession: (() => void) | undefined;
  let loadingSession = false;
  // The permission posture this turn should run in (`auto` for Claude): the
  // opening `session/set_mode`, which allow option a mode-carrying permission
  // request takes, and what a mid-turn mode switch is pulled back to. An
  // approval that itself names a posture moves it — the operator picked that
  // one, so the pull-back must not undo their own choice.
  let activeMode = profile.sessionMode?.(opts);
  // Both set only once the session has answered AND advertises the pinned mode
  // — the ACP adapter omits `auto` for models that cannot run it, and re-arming
  // a mode the session never offered is an error, not a correction.
  let restoreMode: (() => void) | undefined;
  let sessionModes: ReadonlySet<string> = new Set();
  // Serializes the pull-backs so a burst of mode updates cannot leave two
  // `session/set_mode` requests racing for the last word.
  let restoreTail: Promise<void> = Promise.resolve();
  // How many pull-backs are queued or on the wire. Serialization orders them
  // against each OTHER; it says nothing about a permission answer, which the
  // agent applies on its own. One already sent carries the posture that was
  // configured when it left, so the agent can apply it after the answer and
  // land the session in a mode the operator did not pick.
  let restoresPending = 0;
  // Set once the turn has drained: a pull-back that answers after that answers
  // into a transcript nobody is reading in order any more, and its note would
  // land behind the turn's own closing rows — or after `writer.finish()`.
  let closedOut = false;
  let acceptingSteering = true;
  let sendSteering: ((message: SteerMessage) => void) | undefined;
  // True once THIS turn has produced agent output (see {@link isAgentContent}).
  // Steering is refused until then: `_session/steering` appends a user message to
  // the running turn, and an agent engine whose turn holds no assistant message
  // yet ends that turn on a user message, which it treats as a broken turn and
  // aborts the whole process over (`[ede_diagnostic] result_type=user
  // last_content_type=n/a`) — the session badges as crashed and the turn is lost.
  // Refusing is not dropping: `onSteer` reporting false is the documented "not
  // steerable" answer, and the Conductor then queues the message as its own
  // `--resume` turn (conductor.ts `dispatchTurnInner`), which runs the moment
  // this one settles. So an operator who types a follow-up in the seconds
  // between accepting a prompt and the agent's first token gets it answered a
  // turn later instead of killing the session.
  let turnHasAgentContent = false;
  // Replay safety is monotonic, unlike the steering/capacity classifier.
  let executionObserved = false;
  // Background work the agent still runs after its prompt answered; undefined
  // for profiles that end every turn at the prompt response.
  const background = profile.holdsForBackgroundWork === true ? new BackgroundWork() : undefined;
  // Set while the turn is held for that work: a message sent now goes to the
  // live agent as a prompt of its own, because no prompt is open to steer into.
  let sendHeldPrompt: ((message: SteerMessage) => void) | undefined;
  opts.onSteer?.((message) => {
    if (sendHeldPrompt !== undefined && !stopped) {
      sendHeldPrompt(message);
      return true;
    }
    if (!acceptingSteering || !turnHasAgentContent || sendSteering === undefined) return false;
    sendSteering(message);
    return true;
  });
  const stop = (operatorCancel: boolean): void => {
    stopped = true;
    acceptingSteering = false;
    sendHeldPrompt = undefined;
    wakeRetry?.();
    background?.wake();
    if (operatorCancel) aborted = true;
    if (cancelSession === undefined) {
      killAgent(child, operatorCancel);
      return;
    }
    cancelSession();
    if (operatorCancel) {
      // A cooperative adapter can keep generating and running tools after cancel.
      // Stop its process tree immediately instead of waiting for its reply.
      killAgent(child, true);
      return;
    }
    // ACP cancellation is cooperative. Keep the process boundary as a hard
    // backstop if a broken adapter never settles its prompt request.
    cancelKillTimer ??= setTimeout(() => killAgent(child), COOPERATIVE_CANCEL_TIMEOUT_MS);
  };
  const cancel = (): void => stop(true);
  if (opts.signal?.aborted === true) cancel();
  else opts.signal?.addEventListener('abort', cancel, { once: true });
  if (opts.timeoutMs !== undefined) timeout = setTimeout(() => stop(false), opts.timeoutMs);

  const onPermission = async (
    request: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse> => {
    // The ACP agent emits the referenced `tool_call` notification before it
    // asks for approval, but its permission payload carries
    // `_meta.<namespace>.toolName` only for a subagent's tool. Let the queued
    // updates land first so the approval card can name the tool from the
    // adapter's own snapshot ("Bash") and agrees with the `tool_call` events
    // for the same id. Without it the card falls back to ACP's `title`, which
    // for Bash is the raw command line. Drained even with no card to write: the
    // tool name is also how a mode picker is told apart from an ordinary
    // request, and BOTH answers can move the session.
    await drainUpdates().catch(() => undefined);
    if (stopped) return { outcome: { outcome: 'cancelled' } };
    const id = request.toolCall.toolCallId;
    const name = adapter.knownToolName(id) ?? toolName(request.toolCall, metaNamespace);
    // Decided once, from the tool name the card carried, so the answer and the
    // posture it may move cannot be judged by different rules.
    const modePicker = isModePicker(request, sessionModes, name, profile.modePickerTool);
    // Answering a mode picker moved the session, whichever option it picked, so
    // adopt that as the posture to hold for the rest of the turn — otherwise the
    // drift pull-back undoes the answer one update later. An ordinary approval
    // never moves the session, however its option ids happen to be spelled.
    const adopt = (response: RequestPermissionResponse): RequestPermissionResponse => {
      if (modePicker && response.outcome.outcome === 'selected') {
        // A pull-back queued before this answer names the posture that was
        // configured when it was queued, and the agent applies it whenever it
        // gets to it — possibly after this answer has already moved the
        // session. That would leave the turn in a mode nobody picked, and in
        // the refusal case a permissive one where the operator said "keep
        // planning". Assert the adopted posture once more BEHIND the
        // outstanding pull-back, which is the only ordering the agent honours.
        const contested = restoresPending > 0 && response.outcome.optionId !== activeMode;
        activeMode = response.outcome.optionId;
        // `pin` reads `activeMode` when it runs, so this re-asserts the mode
        // adopted just above, not the one being pulled back to.
        if (contested) restoreMode?.();
      }
      return response;
    };
    // A planning turn refuses every request without asking. Whatever an agent asks
    // for here is a step beyond reading — an edit, a command outside its read-only
    // sandbox, Claude's own `ExitPlanMode` — and approving it would carry out part
    // of a plan the operator has not accepted yet. The operator leaves planning
    // through Verity instead, which ends it for every agent the same way.
    const planning = opts.planning === true;
    // Planning may start mid-turn, before opts.planning reflects the new posture.
    // Let these calls reach the gateway in either posture: presenting only shows
    // text, and ending planning still requires the gateway's implementation approval.
    if (planningToolName(name) !== undefined) {
      const allow = request.options.find((option) => option.kind === 'allow_once');
      if (allow !== undefined)
        return { outcome: { outcome: 'selected', optionId: allow.optionId } };
    }
    if (planning || opts.permissionControl !== true || opts.onPermissionRequest === undefined) {
      // No approval UI is wired, so every request is refused. On a mode picker
      // the refusal IS "no, keep planning" and lands the session in `plan`;
      // pulling it back to the configured posture would turn a turn Verity
      // declined to approve into one that runs unattended.
      const reject = request.options.find((option) => option.kind === 'reject_once');
      return adopt(
        reject === undefined
          ? { outcome: { outcome: 'cancelled' } }
          : { outcome: { outcome: 'selected', optionId: reject.optionId } },
      );
    }
    const neutral = permissionRequest(request, name);
    // Every prompt through the ACP adapter is on the ACP channel, whichever agent is
    // behind it: that is the transport whose calls cannot be attested (ADR 0014 D3).
    await writer.writePermission(neutral, 'acp');
    return await new Promise<RequestPermissionResponse>((resolve) => {
      opts.onPermissionRequest?.(neutral, (decision) => {
        resolve(adopt(permissionOption(request, decision, activeMode, modePicker)));
      });
    });
  };

  const onUpdate = async (update: SessionUpdate): Promise<void> => {
    if (stopped) return;
    if (
      profile.telemetryBackend === 'codex-acp' &&
      isAgentContent(update) &&
      capacityText === '' &&
      !(
        update.sessionUpdate === 'agent_message_chunk' &&
        update.content.type === 'text' &&
        parentToolId(update._meta, metaNamespace) === undefined
      )
    ) {
      turnHasAgentContent = true;
    }
    if (update.sessionUpdate === 'tool_call' && capacityText.trim() !== capacityMessage) {
      await writeAll(writer, topLevelText.push(capacityText));
      capacityText = '';
      capacityProse = false;
    }
    // The agent switches modes on its own — a model switch that clamps a mode
    // the new model cannot run, an approval Verity answered generically. Its
    // posture is the operator's, not the turn's, so pull it back rather than
    // finishing the turn in a mode nobody chose. Deliberately not awaited: this
    // runs inside the ordered update queue, which the ACP connection awaits
    // before decoding the next line, so waiting here for a response that has to
    // arrive on that same line stream would deadlock the turn. A pull-back that
    // fails is reported as a `notice` instead of failing the turn — which is why
    // a switch announced after the turn closed out is left alone: there is no
    // longer a transcript to report its outcome into, so it would move the
    // agent's persisted session behind the operator's back, and the next turn
    // pins the mode at `session/new` anyway.
    if (
      update.sessionUpdate === 'current_mode_update' &&
      update.currentModeId !== activeMode &&
      !closedOut
    ) {
      restoreMode?.();
    }
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
      if (parentToolId(update._meta, metaNamespace) === undefined) {
        if (profile.telemetryBackend === 'codex-acp' && !capacityProse) {
          turnHasAgentContent = false;
        }
        // Keep lifecycle signals carried in `_meta`; bypassing the adapter to
        // coalesce prose used to discard task/compaction boundaries attached to
        // the same message chunk.
        for (const event of adapter.consume(update)) {
          if (event.t === 'text' && profile.telemetryBackend === 'codex-acp' && !capacityProse) {
            capacityText += event.delta;
            if (capacityMessage.startsWith(capacityText.trimStart())) {
              turnHasAgentContent = false;
              continue;
            }
            // Only the adapter's standalone refusal is infrastructure output;
            // quoted explanations and ordinary prose keep their original text.
            if (capacityText.trim() === capacityMessage) continue;
            await writeAll(writer, topLevelText.push(capacityText));
            capacityText = '';
            // Chunk boundaries must not turn quoted provider text into a refusal.
            capacityProse = true;
            turnHasAgentContent = true;
          } else {
            if (event.t === 'text') turnHasAgentContent = true;
            await writeAll(writer, event.t === 'text' ? topLevelText.push(event.delta) : [event]);
          }
        }
        return;
      }
    }
    await writeAll(writer, adapter.consume(update));
  };
  const queueUpdate = (update: SessionUpdate): Promise<void> => {
    const queued = updateTail.then(() => onUpdate(update));
    updateTail = queued.catch((error: unknown) => {
      updateError ??= error;
    });
    return queued;
  };
  const drainUpdates = async (): Promise<void> => {
    // Let notification callbacks already decoded ahead of PromptResponse join
    // the queue, then wait for their persist-before-publish work in wire order.
    await new Promise<void>((resolve) => setImmediate(resolve));
    await updateTail;
    if (updateError !== undefined) {
      throw updateError instanceof Error
        ? updateError
        : new Error('ACP session update persistence failed', { cause: updateError });
    }
  };

  try {
    const connect = () =>
      acp
        .client({ name: 'verity' })
        .onRequest(acp.methods.client.session.requestPermission, ({ params }) =>
          onPermission(params),
        )
        .onNotification(acp.methods.client.session.update, ({ params }) => {
          // Suppressed history replay is NOT this turn's content, so it must not
          // arm steering. Arm on decode rather than inside `onUpdate`, so the
          // channel opens as soon as the agent has spoken instead of trailing the
          // persist queue.
          if (loadingSession || stopped) return Promise.resolve();
          background?.observe(params.update._meta);
          if (isAgentContent(params.update)) executionObserved = true;
          if (profile.telemetryBackend === 'codex-acp') {
            // A provider refusal is not assistant content safe for steering.
            // Keep the channel closed until the ordered classifier accepts prose.
            if (params.update.sessionUpdate === 'agent_message_chunk') turnHasAgentContent = false;
          } else if (isAgentContent(params.update)) turnHasAgentContent = true;
          return queueUpdate(params.update);
        })
        .connectWith(processStream(child, opts.worktree), async (agent) => {
          diagnosticPhase = 'initialize';
          const initialized = await agent.request(acp.methods.agent.initialize, {
            protocolVersion: acp.PROTOCOL_VERSION,
            ...(profile.clientCapabilitiesMeta !== undefined
              ? {
                  clientCapabilities: {
                    session: { compaction: {} },
                    _meta: profile.clientCapabilitiesMeta,
                  },
                }
              : { clientCapabilities: { session: { compaction: {} } } }),
          });
          // ADR 0014 D1: an ACP agent has no attested native tool channel, so the
          // brokered Verity tools are offered to it as an HTTP MCP server on the
          // Server's project-bound broker endpoint, authenticated with this turn's
          // bearer. Offered only when the agent advertises HTTP MCP support — an
          // agent that cannot reach the server would otherwise be handed tools it
          // can never call. Every call is still approval-gated server-side; the
          // bearer identifies the turn, it does not authorize anything.
          const gateway = opts.mcpGateway;
          const advertisedHttpMcp = initialized.agentCapabilities?.mcpCapabilities?.http;
          const agentSpeaksHttpMcp =
            advertisedHttpMcp === true ||
            (advertisedHttpMcp === undefined && profile.httpMcpWhenUnspecified === true);
          const mcpServers: McpServer[] =
            agentSpeaksHttpMcp && opts.toolless !== true
              ? [
                  ...(gateway === undefined
                    ? []
                    : [
                        {
                          type: 'http' as const,
                          name: 'verity',
                          url: gateway.url,
                          headers: [{ name: 'Authorization', value: `Bearer ${gateway.token}` }],
                        },
                      ]),
                  // Limited to Verity tools: the operator's own MCP connections stay out.
                  ...(opts.gatewayToolsOnly === true ? [] : (opts.mcpServers ?? [])).map(
                    (server) => ({
                      type: 'http' as const,
                      name: server.name,
                      url: server.url,
                      headers: server.headers.map((header) => ({ ...header })),
                    }),
                  ),
                ]
              : [];
          // A bearer was minted but no server was offered, so tell the turn through the
          // channel its profile supports. Claude carries this in `sessionMeta`; Codex and
          // OpenCode have no native system-prompt slot and receive it in `promptBlocks`.
          let turnOpts = opts;
          if (!agentSpeaksHttpMcp && gateway !== undefined) {
            turnOpts = withSystemDirective(turnOpts, GATEWAY_UNAVAILABLE_DIRECTIVE);
          }
          if (!agentSpeaksHttpMcp && (opts.mcpServers?.length ?? 0) > 0) {
            turnOpts = withSystemDirective(turnOpts, MCP_SERVERS_UNAVAILABLE_DIRECTIVE);
          }
          const metadata = profile.sessionMeta(turnOpts);
          const request = {
            cwd: opts.cwd,
            mcpServers,
            _meta: metadata instanceof Promise ? await metadata : metadata,
          };
          let session: NewSessionResponse;
          if (opts.resumeSessionId !== undefined) {
            diagnosticPhase = 'session_load';
            if (initialized.agentCapabilities?.loadSession !== true) {
              throw new Error(profile.loadSessionUnsupported);
            }
            // Each Verity turn starts a fresh ACP adapter process. `session/resume`
            // addresses a live resource in one adapter process, whereas
            // `session/load` restores the agent's persisted conversation in a new
            // process. Loading replays history through session/update; Verity's
            // canonical event store already contains it, so discard only those
            // replay notifications.
            loadingSession = true;
            const loaded = await agent
              .request(acp.methods.agent.session.load, {
                ...request,
                sessionId: opts.resumeSessionId,
              })
              .catch((error: unknown) => {
                // An ANSWERED "that conversation does not exist" only, and nothing
                // else. Two narrowings, each load-bearing:
                //
                // A JSON-RPC error object means the agent received the load and
                // answered it. A transport failure (the adapter died, the pipe broke)
                // says nothing about the conversation, so it must not disarm the
                // binding: the next turn should resume the same id against a healthy
                // adapter.
                //
                // And of the answers, only `resourceNotFound` is about the
                // conversation. An agent may equally refuse a load because it is not
                // authenticated (-32000), because its own state store failed
                // (-32603), or because the request was malformed — every one of those
                // is a condition of the moment, and dropping a live binding on one
                // would discard a conversation the agent still has, permanently.
                if (
                  error instanceof acp.RequestError &&
                  (error.code === RESOURCE_NOT_FOUND ||
                    profile.isMissingSession?.(error, opts.resumeSessionId!) === true)
                ) {
                  loadRefused = true;
                }
                throw error;
              });
            session = { sessionId: opts.resumeSessionId, ...loaded };
          } else {
            diagnosticPhase = 'session_new';
            session = await agent.request(acp.methods.agent.session.new, request);
          }
          sessionId = session.sessionId;
          diagnosticPhase = 'prompt';
          boundSessionId = session.sessionId;
          cancelSession = () => {
            void agent
              .notify(acp.methods.agent.session.cancel, { sessionId: session.sessionId })
              .catch(() => killAgent(child));
          };
          // `model` is the REQUESTED id, not necessarily the one that serves the turn.
          // This event has to be written here — it carries the agent's session id, which
          // downstream state binds to, and it precedes `configureSession`, which is where
          // a profile learns whether the session's vocabulary even contains the requested
          // model. A profile that cannot select it says so with a notice naming the model
          // that does run (see `acp-codex-backend.ts` and `acp-opencode-backend.ts`); the
          // event, and the usage attribution derived from it, keep the requested id.
          // Correcting them would mean a second, later `session` event or a mutable
          // model field on the session record — worth doing when attribution has to be
          // exact, and deliberately not part of the OpenCode migration.
          await writer.write({
            t: 'session',
            id: session.sessionId,
            model: opts.model ?? profile.defaultModelLabel(opts),
            worktree: opts.worktree,
          });
          await writer.write({ t: 'status', state: 'running' });
          sessionModes = new Set(session.modes?.availableModes.map((mode) => mode.id) ?? []);
          let setMode: (() => Promise<unknown>) | undefined;
          if (activeMode !== undefined && sessionModes.has(activeMode)) {
            const pin = (): Promise<unknown> =>
              agent.request(acp.methods.agent.session.setMode, {
                sessionId: session.sessionId,
                modeId: activeMode,
              });
            setMode = pin;
            restoreMode = () => {
              restoresPending += 1;
              restoreTail = restoreTail
                .then(pin)
                .then(() => undefined)
                .catch(() => {
                  // A refused pull-back is not worth failing the turn over, but it
                  // must not pass silently either: the rest of the turn then runs
                  // in a posture nobody chose, and the transcript is the only
                  // place the operator can see that. Queued with the session's
                  // other events so the note lands in wire order — and only while
                  // there is still a turn to write it into.
                  if (closedOut) return;
                  const mode = activeMode;
                  updateTail = updateTail
                    .then(() =>
                      writer.write({
                        t: 'notice',
                        text: `Could not restore the "${mode ?? 'configured'}" permission mode; this turn continues in the mode the agent switched to.`,
                      }),
                    )
                    .catch(() => undefined);
                })
                .finally(() => {
                  restoresPending -= 1;
                });
            };
          } else {
            // A mode the session never offered stays unarmed: the adapter omits
            // `auto` for models that cannot run it, and its own clamped mode is
            // the safe one to keep.
            activeMode = undefined;
          }
          await profile.configureSession?.(
            {
              sessionId: session.sessionId,
              session,
              request: (method, params) => agent.request(method, params),
              notice: async (text) => {
                await writer.write({ t: 'notice', text });
              },
            },
            opts,
          );
          // Pinned after the profile's own setup, and unconditionally: selecting a
          // model can clamp the session into a mode that model supports, and on a
          // loaded session the `current_mode_update` announcing it is suppressed
          // along with the replayed history. The mode the session reported at
          // creation is therefore not evidence of the mode it is in now — assert
          // it rather than trust it. Awaited, unlike the drift pull-back: the mode
          // has to hold before the prompt goes out, or the turn's first tool call
          // runs in a posture nobody chose.
          if (
            opts.planning === true &&
            setMode === undefined &&
            profile.planningViaConfig !== true
          ) {
            throw new Error('The agent does not support the required planning permission mode.');
          }
          if (setMode !== undefined) {
            try {
              await setMode();
            } catch {
              if (opts.planning === true)
                throw new Error('The agent refused the required planning permission mode.');
              // The mode catalogue is reported once, at session creation, and ACP
              // offers no way to re-read it: `session/set_config_option` answers
              // with config options only. So a model selected just above can have
              // narrowed the modes out from under the pin — the adapter drops
              // `auto` for models that cannot run it — and the assertion is the
              // first place that shows. The agent's clamped mode is the safe one
              // to keep, and a posture Verity never got is not worth failing a
              // turn over. Disarm rather than retry: a pull-back to a mode this
              // session refuses would fail identically for the rest of the turn,
              // and with no posture of our own an `ExitPlanMode` picker falls
              // back to the agent's default choice.
              const wanted = activeMode;
              activeMode = undefined;
              restoreMode = undefined;
              await writer.write({
                t: 'notice',
                text: `The agent refused the "${wanted ?? 'configured'}" permission mode; this turn runs in the mode it chose instead.`,
              });
            }
          }
          sendSteering = (message) => {
            void agent
              .request('_session/steering', {
                sessionId: session.sessionId,
                prompt: [{ type: 'text', text: message.text }, ...imageBlocks(message.attachments)],
                _meta: { steering: { idleBehavior: 'promptRequired' } },
              })
              .catch(() => undefined);
          };
          // Keep load-history suppression active through all session setup. The
          // new prompt is the first point after which an agent_message_chunk can
          // belong to this turn rather than ACP's replay of canonical history.
          loadingSession = false;
          promptDispatched = true;
          let prompt;
          const promptUsage = { ...ZERO_USAGE };
          for (let attempt = 0; ; attempt += 1) {
            capacityText = '';
            capacityProse = false;
            capacityFailure = false;
            turnHasAgentContent = false;
            prompt = await agent.request(acp.methods.agent.session.prompt, {
              sessionId: session.sessionId,
              // Continuing the bound conversation preserves completed tool work
              // instead of replaying the original request after side effects.
              prompt:
                attempt === 0
                  ? promptBlocks(turnOpts, profile)
                  : [{ type: 'text', text: 'Continue from where you stopped.' }],
            });
            const attemptUsage = usage(prompt);
            promptUsage.inputTokens += attemptUsage.inputTokens;
            promptUsage.outputTokens += attemptUsage.outputTokens;
            promptUsage.cacheReadTokens += attemptUsage.cacheReadTokens;
            promptUsage.cacheCreationTokens += attemptUsage.cacheCreationTokens;
            await drainUpdates();
            capacityFailure = capacityText.trim() === capacityMessage;
            if (capacityText !== '' && !capacityFailure) {
              await writeAll(writer, topLevelText.push(capacityText));
            }
            capacityText = '';
            if (!capacityFailure || stopped) break;
            await writeAll(writer, topLevelText.flush());
            if (attempt >= 2) {
              await writer.write({ t: 'error', kind: 'model_capacity', message: capacityMessage });
              break;
            }
            acceptingSteering = false;
            await writer.write({
              t: 'error',
              kind: 'model_capacity_retry',
              message: `Selected model is at capacity. Retrying in 5 seconds (${attempt + 1}/2).`,
            });
            await new Promise<void>((resolve) => {
              const timer = setTimeout(done, 5_000);
              function done(): void {
                clearTimeout(timer);
                wakeRetry = undefined;
                resolve();
              }
              wakeRetry = done;
              if (stopped) done();
            });
            if (stopped) throw new Error('ACP turn stopped during capacity retry');
            acceptingSteering = true;
          }
          if (
            background !== undefined &&
            !stopped &&
            !capacityFailure &&
            prompt.stopReason !== 'cancelled'
          ) {
            // The prompt has answered: a steer now would land in a finished prompt.
            // Send a message from here on as a prompt of its own instead. An
            // outstanding one counts as live work, so a message that arrives while
            // the hold is still being decided holds the turn until it is answered,
            // rather than waiting in the queue behind a hold that then engages.
            acceptingSteering = false;
            // Set once the agent process ends; it explains a lost message itself.
            let agentExited = false;
            sendHeldPrompt = (message) => {
              background.beginPrompt();
              void agent
                .request(acp.methods.agent.session.prompt, {
                  sessionId: session.sessionId,
                  prompt: [
                    { type: 'text', text: message.text },
                    ...imageBlocks(message.attachments),
                  ],
                })
                .then((answer) => {
                  const answerUsage = usage(answer);
                  promptUsage.inputTokens += answerUsage.inputTokens;
                  promptUsage.outputTokens += answerUsage.outputTokens;
                  promptUsage.cacheReadTokens += answerUsage.cacheReadTokens;
                  promptUsage.cacheCreationTokens += answerUsage.cacheCreationTokens;
                })
                .catch(() => {
                  // onSteer already accepted the message; say that it did not
                  // arrive rather than let it vanish. Queued with the session's
                  // other events so the note lands in wire order.
                  if (stopped || closedOut || agentExited) return;
                  updateTail = updateTail
                    .then(() =>
                      writer.write({
                        t: 'notice',
                        text: 'Your message could not be delivered to the agent while it was waiting for background work. Send it again once this turn has ended.',
                      }),
                    )
                    .catch(() => undefined);
                })
                .finally(() => background.endPrompt());
            };
            await drainUpdates();
            const quietMs = opts.backgroundQuietMs ?? BACKGROUND_QUIET_MS;
            if (!background.busy && background.observedWork) {
              // Work ended during the prompt: the cycle that reacts to it may only
              // start after the prompt answered, so give it one quiet window.
              await background.waitUntilQuiet(quietMs, Date.now() + quietMs);
              await drainUpdates();
            }
            if (!background.busy || stopped) {
              // Decided synchronously with the check: no message can slip in between.
              sendHeldPrompt = undefined;
            } else {
              // The agent's answer so far is complete prose: publish it now, so the
              // operator reads it while the work it started keeps running.
              await writeAll(writer, topLevelText.flush());
              await writer.write({
                t: 'task',
                id: BACKGROUND_HOLD_TASK_ID,
                phase: 'started',
                description: 'Waiting for background work',
              });
              const deadline = Date.now() + (opts.backgroundHoldMaxMs ?? BACKGROUND_HOLD_MAX_MS);
              // An agent that dies while held has nothing left to wait for.
              const onAgentExit = (): void => {
                agentExited = true;
                // No agent is left to receive a message: let the Conductor queue it.
                sendHeldPrompt = undefined;
                background.wake();
              };
              void child.exited.then(onAgentExit, onAgentExit);
              // Checked before every wait: a Stop during the awaits above has already
              // fired its wake, and waiting after it would sit out the whole limit.
              let outcome: BackgroundHoldOutcome = 'woken';
              while (outcome === 'woken' && !stopped && !agentExited) {
                outcome = await background.waitUntilQuiet(quietMs, deadline);
              }
              sendHeldPrompt = undefined;
              if (stopped || agentExited) {
                // Close the marker on every way out, so no reader is left with a
                // hold that never ends; the turn's own terminal row follows.
                await writer
                  .write({
                    t: 'task',
                    id: BACKGROUND_HOLD_TASK_ID,
                    phase: 'ended',
                    status: stopped ? 'stopped' : 'failed',
                  })
                  .catch(() => undefined);
                if (stopped) throw new Error('ACP turn cancelled');
                throw new Error('ACP agent exited while background work was running');
              }
              await drainUpdates();
              await writeAll(writer, topLevelText.flush());
              await writer.write({
                t: 'task',
                id: BACKGROUND_HOLD_TASK_ID,
                phase: 'ended',
                status: outcome === 'deadline' ? 'stopped' : 'completed',
              });
              if (outcome === 'deadline') {
                // Interrupt a cycle that is still running; the teardown below then
                // ends the background tasks along with the agent process.
                cancelSession?.();
                await writer.write({
                  t: 'notice',
                  text: `Background work was still running after ${formatHoldLimit(
                    opts.backgroundHoldMaxMs ?? BACKGROUND_HOLD_MAX_MS,
                  )}; Verity ended it with this turn.`,
                });
              }
            }
          }
          acceptingSteering = false;
          // A response already queued on stdout can outlive process termination.
          // Do not let its callback settle the stopped turn a second time.
          if (aborted) throw new Error('ACP turn cancelled');
          // Drain first: a `current_mode_update` decoded alongside the prompt
          // response only fires its pull-back once the queue admits it, so a tail
          // sampled before the drain would miss the restore the drain itself
          // starts. Then wait for that pull-back — its failure note is queued only
          // once it settles, and it belongs in THIS turn's transcript — bounded,
          // because an agent that never answers `session/set_mode` must not hold a
          // turn whose prompt has already returned. The second drain flushes a
          // note the restore queued while settling.
          //
          // Re-sampled rather than awaited once: a drift announced while the
          // pull-back was settling queues another one behind it, and the tail
          // sampled before that is already stale — the turn would close out with
          // the newest restore still in flight and `closedOut` swallowing its
          // note. Settled means a pull-back finished with nothing new behind it.
          let modeSettled = false;
          let modeAnswered = true;
          for (let pass = 0; pass < MODE_SETTLE_PASSES; pass += 1) {
            await drainUpdates();
            const tail = restoreTail;
            if (!(await settled(tail))) {
              modeAnswered = false;
              break;
            }
            if (tail === restoreTail) {
              modeSettled = true;
              break;
            }
          }
          await drainUpdates();
          if (aborted) throw new Error('ACP turn cancelled');
          closedOut = true;
          if (!aborted) {
            await writeAll(writer, adapter.flush());
            await writeAll(writer, topLevelText.flush());
          }
          if (!modeSettled) {
            // Giving up on the pull-back leaves the same blind spot a refused one
            // would: the turn ran on in a posture nobody chose. Unknown rather
            // than failed, and said so either way — separating the agent that
            // never answered from the one that answered and switched away again,
            // because only the second is still changing modes as the turn ends.
            await writer.write({
              t: 'notice',
              text: modeAnswered
                ? `The agent kept switching away from the "${activeMode ?? 'configured'}" permission mode; this turn may have continued in another one.`
                : `The agent never answered the change back to the "${activeMode ?? 'configured'}" permission mode; this turn may have continued in another one.`,
            });
          }
          await writer.write({
            t: 'result',
            usage: promptUsage,
            stopReason: prompt.stopReason,
            telemetry: {
              backend: profile.telemetryBackend,
              mode: opts.resumeSessionId === undefined ? 'new' : 'resume',
              resumed: opts.resumeSessionId !== undefined,
            },
          });
          // An operator cancel is not a crash. A settled-by-cancel turn carries NO
          // terminal `status`; the conductor appends the canonical `interrupted`
          // marker instead. Writing `crashed` here badges every stopped turn as
          // failed: the mobile reducer keeps the last `status` and never
          // revisits it on `interrupted`, so client and server would disagree
          // (`deriveSessionStatus` settles on the later `interrupted`). A
          // cancellation Verity did not ask for — the turn timeout, which stops
          // the session without setting `aborted` — stays a crash.
          if (capacityFailure) {
            await writer.write({ t: 'status', state: 'crashed' });
          } else if (prompt.stopReason !== 'cancelled') {
            await writer.write({ t: 'status', state: 'completed' });
          } else if (!aborted) {
            await writer.write({ t: 'status', state: 'crashed' });
          }
          await writer.write({
            t: 'diagnostic',
            source: 'agent',
            outcome: capacityFailure
              ? 'failed'
              : prompt.stopReason === 'cancelled'
                ? aborted
                  ? 'cancelled'
                  : 'failed'
                : 'completed',
            phase: diagnosticPhase,
            backend: profile.telemetryBackend,
          });
          await writer.finish();
          return prompt;
        });
    // Codex waits only 30s for a backfill whose interrupted lease can last 15m.
    // Retry only initialization: replaying session setup or a prompt is unsafe.
    let result;
    for (;;) {
      try {
        result = await connect();
        break;
      } catch (error) {
        if (
          profile.telemetryBackend !== 'codex-acp' ||
          !isInitializing() ||
          boundSessionId !== undefined ||
          stopped ||
          Date.now() >= startupRecoveryDeadline ||
          !/timed out waiting for state db backfill after 30s\s*\(status: running\)/.test(
            child.stderr(),
          )
        )
          throw error;
        child.closeStdin?.();
        killAgent(child);
        // Wait for teardown before another adapter shares the same runtime home.
        const exited = await new Promise<boolean>((resolve) => {
          let settled = false;
          const timer = setTimeout(
            () => done(false),
            Math.max(0, Math.min(10_000, startupRecoveryDeadline - Date.now())),
          );
          function done(didExit: boolean): void {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            wakeRetry = undefined;
            resolve(didExit);
          }
          wakeRetry = () => done(false);
          void child.exited.then(
            () => done(true),
            () => done(false),
          );
          if (stopped) done(false);
        });
        if (!exited || stopped) throw error;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, Math.min(5_000, startupRecoveryDeadline - Date.now()));
          function done(): void {
            clearTimeout(timer);
            wakeRetry = undefined;
            resolve();
          }
          wakeRetry = done;
          if (stopped) done();
        });
        if (stopped || Date.now() >= startupRecoveryDeadline) throw error;
        child = spawn();
      }
    }
    return {
      sessionId: boundSessionId,
      exitCode: capacityFailure || (result.stopReason === 'cancelled' && !aborted) ? 1 : 0,
      stderr: child.stderr(),
      aborted,
    };
  } catch (error) {
    const turnActive = isPrompting() && !closedOut;
    acceptingSteering = false;
    const message = acpErrorMessage(error, opts.env ?? process.env);
    await drainUpdates().catch(() => undefined);
    closedOut = true;
    // Unexpected disconnects preserve buffered prose and completed contracts.
    // An explicit Stop must not publish another text fragment or action card.
    if (!aborted) {
      if (capacityText !== '') {
        await writeAll(writer, topLevelText.push(capacityText)).catch(() => undefined);
        capacityText = '';
      }
      await writeAll(writer, adapter.flush()).catch(() => undefined);
      await writeAll(writer, topLevelText.flush()).catch(() => undefined);
    }
    // EOF can precede the process close event; wait briefly for drained stderr and
    // exit metadata, without stalling a failure on a wedged remote channel.
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    let processExitCode: number | undefined;
    await Promise.race([
      child.exited.then(
        (code) => {
          processExitCode = code;
          return true;
        },
        () => false,
      ),
      new Promise<boolean>((resolve) => {
        exitTimer = setTimeout(() => resolve(false), 250);
      }),
    ]);
    if (exitTimer !== undefined) clearTimeout(exitTimer);
    const exitDetails = child.exitDetails?.();
    const actualExitCode = exitDetails?.signal
      ? 128 + osConstants.signals[exitDetails.signal]
      : (exitDetails?.code ?? processExitCode);
    const memoryGuardKill =
      actualExitCode === 137 && child.stderr().split(/\r?\n/u).includes('VERITY_MEMORY_GUARD_KILL');
    const crashMessage = memoryGuardKill
      ? 'Memory limit reached — the memory guard stopped the agent.'
      : actualExitCode === 137
        ? 'Agent was killed (SIGKILL, exit 137); possible memory pressure.'
        : message;
    const stderr = `${child.stderr()}\n${crashMessage}`;
    const processFailure =
      !aborted &&
      exitDetails !== undefined &&
      (exitDetails.code !== 0 || exitDetails.signal !== null || turnActive)
        ? {
            ...(opts.model === undefined ? {} : { model: opts.model.slice(0, 200) }),
            exitCode: exitDetails.code,
            signal: exitDetails.signal,
            turnActive,
            stderrTail: redactProcessStderr(child.stderr(), opts.env ?? process.env).slice(-65_536),
          }
        : {};
    // The ACP analogue of Codex's `thread.started` gate. `session/prompt` is
    // dispatched only after `session/new` or `session/load` has ANSWERED, and
    // that answer is the only thing that assigns `boundSessionId` — so an
    // unbound session is positive protocol evidence that this turn's prompt
    // never reached the agent, not the forbidden inference from missing
    // transcript events. Paired with an explicit rejection it is the one
    // failure class the conductor may replay (`maybeAutoResume`).
    //
    // Read off the adapter's stderr as well as the thrown message, the way the
    // retired native runner read `RunResult.stderr`: an agent that dies over a
    // rejected login prints the reason on stderr and leaves JSON-RPC with a
    // bare transport error, so the message alone would classify almost nothing.
    const failedBeforeExecution =
      !aborted &&
      actualExitCode !== 137 &&
      boundSessionId === undefined &&
      isExplicitPreExecutionRejection(stderr);
    // An operator cancel reaches this path whenever the adapter dies before
    // answering `session/prompt` after its process tree is killed. `aborted` is
    // set ONLY by the operator signal (the turn timeout stops via `stop(false)`). The
    // disconnect is then self-inflicted, so record it exactly like the
    // cooperative cancel above and like the native backend: no `error` row for
    // a stop the operator asked for, and no terminal `status`, which the
    // mobile reducer would keep as `crashed` even after the conductor appends
    // `interrupted`. The message stays in the returned `stderr`.
    //
    // A replayable pre-execution failure is held out for the other reason: the
    // retry has to stay ONE logical transcript turn, and the conductor's own
    // defense-in-depth guard drops any attempt that persisted an event. Belt
    // and braces as the code stands — an unbound session means the writer never
    // bound either, so these two would buffer and then be discarded by
    // {@link SessionWriter.finish} — but the invariant is the point, and it
    // should not rest on where the writer happens to drop events today.
    if (sessionId !== undefined && !aborted && !failedBeforeExecution) {
      const usageLimit = actualExitCode !== 137 && isUsageLimitError(message);
      await writer
        .write({
          t: 'error',
          kind: memoryGuardKill ? 'memory_limit' : usageLimit ? 'usage_limit' : 'acp',
          message: crashMessage,
        })
        .catch(() => undefined);
      await writer
        .write({ t: 'status', state: usageLimit ? 'completed' : 'crashed' })
        .catch(() => undefined);
    }
    if (sessionId !== undefined || opts.storeSessionId !== undefined) {
      const diagnostic = {
        t: 'diagnostic',
        source: 'agent',
        outcome: aborted ? 'cancelled' : 'failed',
        phase: diagnosticPhase,
        backend: profile.telemetryBackend,
        ...(error instanceof acp.RequestError ? { code: error.code } : {}),
        ...processFailure,
      } as const;
      if (writer.currentSessionId !== undefined) {
        await writer.write(diagnostic).catch(() => undefined);
      } else {
        // A refused session/load never binds SessionWriter. The existing Verity
        // session still owns this attempt, so persist the metadata directly.
        const storeId = opts.storeSessionId ?? opts.resumeSessionId;
        if (storeId !== undefined && (await opts.store.getSession(storeId)) !== undefined) {
          const { seq, ts } = await opts.store.appendEvent(storeId, diagnostic).catch(() => ({
            seq: undefined,
            ts: undefined,
          }));
          if (seq !== undefined && ts !== undefined) {
            opts.bus?.publish(storeId, { seq, ts, event: diagnostic });
          }
        }
      }
    }
    await writer.finish().catch(() => undefined);
    return {
      sessionId: boundSessionId,
      exitCode: aborted
        ? 143
        : actualExitCode !== undefined && actualExitCode !== 0
          ? actualExitCode
          : 1,
      stderr,
      aborted,
      ...(failedBeforeExecution ? { failedBeforeExecution: true as const } : {}),
      ...(executionObserved ? { executionObserved: true as const } : {}),
      ...(loadRefused && !aborted && !executionObserved ? { staleResume: true as const } : {}),
    };
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    if (cancelKillTimer !== undefined) clearTimeout(cancelKillTimer);
    opts.signal?.removeEventListener('abort', cancel);
    child.closeStdin?.();
    killAgent(child);
    void child.exited.catch(() => 1);
  }
}

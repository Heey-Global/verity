import { DISMISSED_PLAN_SYSTEM_PROMPT, PLANNING_ACTIVE_SYSTEM_PROMPT } from '@verity/events';
import type { SessionRecord } from '@verity/store';
import type { RunTurnOptions } from './backend-contract.js';
import type { ConductorDeps } from './conductor-deps.js';
import type { StartOptions, TurnOptions } from './conductor.js';
import { PLANNING_PERMISSION_MODE } from './runner.js';
import { resumeSystemPrompt, turnSystemPrompt, type TurnCodeHost } from './turn-system-prompt.js';

type RunOptionDependencies = Pick<
  ConductorDeps,
  | 'store'
  | 'permissionMode'
  | 'timeoutMs'
  | 'spawner'
  | 'command'
  | 'transcript'
  | 'serverManagedTranscript'
  | 'claudeHome'
  | 'bus'
  | 'env'
>;

/** What the session's planning state asks of this turn; empty outside planning. */
export function planningDirective(
  session: SessionRecord,
  planning: boolean,
  compact: boolean,
): string {
  if (!planning) return session.planning === 'discarded' ? DISMISSED_PLAN_SYSTEM_PROMPT : '';
  if (!compact) return PLANNING_ACTIVE_SYSTEM_PROMPT;
  return PLANNING_ACTIVE_SYSTEM_PROMPT.replaceAll('verity_start_planning', 'verity_planning_start')
    .replaceAll('verity_present_plan', 'verity_planning_present')
    .replaceAll('verity_end_planning', 'verity_planning_implement')
    .replace('call the same tool with action "discard"', 'call `verity_planning_discard`');
}

export function buildRunOpts(
  deps: RunOptionDependencies,
  {
    sessionId,
    prompt,
    session,
    opts,
    includeRuntimePrompt,
    codeHost,
    planning,
    compact,
    permissionControl,
  }: {
    sessionId: string;
    prompt: string;
    session: SessionRecord;
    opts: TurnOptions;
    includeRuntimePrompt: boolean;
    codeHost: TurnCodeHost;
    planning: boolean;
    compact: boolean;
    permissionControl: boolean;
  },
): RunTurnOptions {
  const permissionMode = planning
    ? PLANNING_PERMISSION_MODE
    : (opts.permissionMode ?? deps.permissionMode);
  const timeoutMs = opts.timeoutMs ?? deps.timeoutMs;
  const systemPrompt = includeRuntimePrompt
    ? turnSystemPrompt(codeHost, compact)
    : resumeSystemPrompt(codeHost, compact);
  // exactOptionalPropertyTypes: omit absent keys rather than assign undefined.
  return {
    store: deps.store,
    worktree: session.worktree,
    cwd: session.worktree,
    prompt,
    // Install runtime directives only when this turn starts a backend context.
    // Resumed contexts already carry the heavy runtime policy, but still receive
    // compact convergence directives that must affect existing long-lived
    // sessions: user-facing terminology and visible-media output contracts.
    // Planning, tasks and other state that changes between turns: see turn-state.ts.
    appendSystemPrompt: systemPrompt,
    model: opts.model ?? session.model,
    storeSessionId: sessionId,
    // Hold stdin open so a mid-turn operator message can be folded into THIS
    // running turn (#101). The steer channel the runner surfaces via `onSteer` is
    // captured by the RunnerClient and exposed as `RunnerTurn.steer`.
    steerable: true,
    // Mid-turn permission control loop (#27): surface each prompt so the operator
    // can approve/deny via decidePermission. Only when the conductor is configured
    // for it; otherwise the legacy posture applies. The runner's `onPermissionRequest`
    // is wired by the RunnerClient (which owns the respond channel and forwards the
    // inbound request to the conductor's `onPermissionRequest` hook).
    ...(permissionControl ? { permissionControl: true } : {}),
    ...(permissionMode !== undefined ? { permissionMode } : {}),
    ...(planning ? { planning: true } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(opts.allowedTools !== undefined ? { allowedTools: opts.allowedTools } : {}),
    ...(opts.disallowedTools !== undefined ? { disallowedTools: opts.disallowedTools } : {}),
    ...(opts.attachments !== undefined ? { attachments: opts.attachments } : {}),
    ...(deps.spawner !== undefined ? { spawner: deps.spawner } : {}),
    ...(deps.command !== undefined ? { command: deps.command } : {}),
    ...(deps.transcript !== undefined && deps.serverManagedTranscript !== true
      ? { transcript: deps.transcript }
      : {}),
    ...(deps.claudeHome !== undefined ? { claudeHome: deps.claudeHome } : {}),
    ...(deps.bus !== undefined ? { bus: deps.bus } : {}),
    ...(deps.env !== undefined || opts.protectedEnvironment !== undefined
      ? { env: { ...(deps.env ?? process.env), ...opts.protectedEnvironment } }
      : {}),
  };
}

export function buildStartOpts(
  deps: RunOptionDependencies,
  permissionControl: boolean,
  opts: StartOptions,
  codeHost: TurnCodeHost,
  onSession: (id: string) => void | Promise<void>,
): RunTurnOptions {
  const permissionMode = opts.permissionMode ?? deps.permissionMode;
  const timeoutMs = opts.timeoutMs ?? deps.timeoutMs;
  // Fresh run: NO resumeSessionId. cwd = worktree. onSession surfaces the
  // claude-minted id early. Model omitted → claude's headless default.
  return {
    store: deps.store,
    ...(opts.sessionId !== undefined ? { storeSessionId: opts.sessionId } : {}),
    worktree: opts.worktree,
    cwd: opts.worktree,
    prompt: opts.prompt,
    // Same per-turn directives (choices #97 + delegation #138) on a fresh session.
    appendSystemPrompt:
      opts.appendSystemPrompt === undefined
        ? turnSystemPrompt(codeHost)
        : `${turnSystemPrompt(codeHost)}\n\n${opts.appendSystemPrompt}`,
    onSession,
    // Mid-turn permission control loop (#27) for the first turn of a fresh session.
    // The runner's `onPermissionRequest` is wired by the RunnerClient; startSession's
    // hook parks it under the bound id (or denies safe before the id binds).
    ...(permissionControl ? { permissionControl: true } : {}),
    // Images seed the fresh agent riding along with the prompt. Non-empty
    // attachments flip the runner onto its stream-json stdin path (the spawn is
    // already steerable, so that path is live), feeding one image block per
    // upload in the seed user message.
    ...(opts.attachments !== undefined ? { attachments: opts.attachments } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(permissionMode !== undefined ? { permissionMode } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(opts.allowedTools !== undefined ? { allowedTools: opts.allowedTools } : {}),
    ...(opts.disallowedTools !== undefined ? { disallowedTools: opts.disallowedTools } : {}),
    ...(deps.spawner !== undefined ? { spawner: deps.spawner } : {}),
    ...(deps.command !== undefined ? { command: deps.command } : {}),
    ...(deps.transcript !== undefined && deps.serverManagedTranscript !== true
      ? { transcript: deps.transcript }
      : {}),
    ...(deps.claudeHome !== undefined ? { claudeHome: deps.claudeHome } : {}),
    ...(deps.bus !== undefined ? { bus: deps.bus } : {}),
    ...(deps.env !== undefined ? { env: deps.env } : {}),
  };
}

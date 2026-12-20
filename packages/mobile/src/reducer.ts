import { assistantMessageText } from '@verity/events';
import type { SessionDevServer } from './api.js';
import type {
  AgentEvent,
  AgentStatus,
  PermissionDenial,
  RateLimitWindow,
  UsageTotals,
} from '@verity/events';
import type {
  AgentTextMessage,
  ChoicesMessage,
  DependencyStatusMessage,
  AutomationProposalMessage,
  Message,
  PendingPermission,
  ToolCallMessage,
  UserTextMessage,
} from './happy/message.js';
import type { StreamEventFrame } from './wire.js';
import { agentEventDescriptor } from './ui/agentEvent.js';

const MAX_TRACKED_RATE_LIMITS = 32;

export interface SessionState {
  sessionId: string | undefined;
  model: string | undefined;
  status: AgentStatus | undefined;
  messages: Message[];
  devServers?: SessionDevServer[];
  /** Live cumulative token usage across the session's completed turns (§13a). */
  usage: UsageTotals;
  /** Tools the session's turns requested but were denied (§5b). Each entry may
   * additionally carry `toolUseId` + `input` for correlation when the backend
   * surfaces them (#26). */
  permissionDenials: PermissionDenial[];
  /** Latest provider rate-limit status (§13a), or undefined until one arrives. The
   * SDK emits a `rate_limit` event per turn; we keep only the latest as state
   * (the screen shows a single banner when `status !== 'allowed'`) rather than a
   * per-turn transcript row, which was noise. */
  rateLimit:
    | {
        status: string;
        resetsAt: number;
        window: RateLimitWindow;
        usedPercent?: number;
        providerLabel: string;
      }
    | undefined;
  /**
   * The LIVE per-tool permission prompt the in-flight turn is paused on (#149), or
   * `undefined` when none is pending. Derived from the canonical `permission` event
   * the mid-turn runner emits (#27); the screen renders it as an approve/deny prompt
   * above the input and POSTs the operator's decision. At most one is pending at a
   * time (the turn blocks on it). Cleared when the tool runs (a matching `tool_call`/
   * `tool_result` arrives), the turn ends (`result`/`interrupted`), or a new turn
   * starts (`prompt`/fresh `session`). DISTINCT from `permissionDenials` (the
   * post-hoc denied-tool list folded off `result`, #26) — that's a record of what was
   * blocked; this is the live decision point. */
  pendingPermission: PendingPermission | undefined;
  /**
   * True while a turn is in flight (issue #79) — derived from the stream so the
   * screen can show a Stop button (the adapter emits no `status` events live, so
   * `status` above stays undefined on the live stream). Set true when a turn
   * starts (`prompt` from the operator, or the fresh-session `session` bind) and
   * false on a terminal event (`result` or `interrupted`). A `result` that lands
   * while a background task (sub-agent / `run_in_background`) is still open does
   * NOT clear it — that `result` is an intra-turn checkpoint and the backend
   * re-invokes with a later `result` once the task finishes. A canonical `error`
   * is a mid-turn adapter diagnostic, NOT a turn terminator, so it does NOT clear
   * this. After replaying a finished session it lands false (the last turn ended
   * in a `result`).
   */
  running: boolean;
}

const STALE_CLAUDE_RESUME_ERROR = /No conversation found with session ID/i;

function shouldRenderAgentEvent(event: AgentEvent): boolean {
  return !(
    event.t === 'error' &&
    event.kind === 'claude_result_error' &&
    STALE_CLAUDE_RESUME_ERROR.test(event.message)
  );
}

function shallowRecordEqual(
  left: object,
  right: object,
  excluded: readonly string[] = [],
): boolean {
  const leftFields = Object.entries(left).filter(([key]) => !excluded.includes(key));
  const rightFields = Object.entries(right).filter(([key]) => !excluded.includes(key));
  return (
    leftFields.length === rightFields.length &&
    leftFields.every(
      ([key, value]) =>
        Object.hasOwn(right, key) && Object.is(value, (right as Record<string, unknown>)[key]),
    )
  );
}

function samePublishedMessage(left: Message, right: Message): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'tool-call' && right.kind === 'tool-call') {
    return (
      shallowRecordEqual(left, right, ['tool', 'children']) &&
      shallowRecordEqual(left.tool, right.tool) &&
      left.children.length === right.children.length &&
      left.children.every((child, index) => child === right.children[index])
    );
  }
  return shallowRecordEqual(left, right);
}

/**
 * Folds a session's canonical event stream into the mobile transcript model
 * ({@link Message}[]) the forked Happy renderer consumes. Stateful: streaming
 * `text`/`thinking` deltas accumulate into a single `agent-text` message until a
 * block boundary (any other event) closes it, so the transcript reads as whole
 * blocks rather than per-delta fragments.
 *
 * Coalescing note: the canonical `text` event carries no block id, so
 * consecutive `text` events (whether streaming deltas of one block or distinct
 * adjacent text blocks) DELIBERATELY merge into one `agent-text` message — there
 * is no signal to split them, and one continuous message reads better than
 * fragments. `thinking` does carry a `blockId`, so thinking blocks stay
 * distinct. (If per-text-block separation is ever needed, the adapter must emit
 * a text block boundary — a server-side change.)
 *
 * Handles `session`/`status`/`text`/`thinking`, `tool_call`/`tool_result`
 * correlation (a result updates its call's message in place, keyed by tool id),
 * and `result` (folds `usage` + `permissionDenials` into the live session
 * totals — the client-side mirror of the server's `aggregateUsage`). Lifecycle
 * events `compaction`/`error`/`raw` become standalone `agent-event` messages
 * (rendered via the `ui/agentEvent` descriptor); `rate_limit` is kept as the
 * latest session state (`rateLimit`) for the screen's banner, not a row. A
 * `choices` event (issue #97) becomes a `choices` message the screen renders as
 * tappable Quick-Action chips.
 *
 * A live `permission` event (issue #149, emitted by the mid-turn streaming-stdin
 * runner #27) becomes the `pendingPermission` state — the per-tool approve/deny
 * prompt the screen renders above the input; it clears when the tool runs, the turn
 * ends, or a new turn starts. (Distinct from `permissionDenials`, the post-hoc
 * denied-tool list folded off `result` #26.)
 */
export class SessionReducer {
  private _devServers: SessionDevServer[] | undefined;
  private _sessionId: string | undefined;
  private _model: string | undefined;
  private _status: AgentStatus | undefined;
  private _activitySeq = 0;
  private _settledSeq = 0;
  private readonly _messages: Message[] = [];
  private readonly messageSnapshots = new WeakMap<Message, Message>();
  private publishedMessages: Message[] | undefined;

  private appendMessage(message: Message): void {
    this._messages.push(message);
    this.publishedMessages = undefined;
  }

  private messageChanged(message: Message): void {
    this.messageSnapshots.delete(message);
    this.publishedMessages = undefined;
  }

  private readonly _usage: UsageTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    turns: 0,
  };
  private readonly _permissionDenials: PermissionDenial[] = [];
  private _rateLimit: SessionState['rateLimit'];
  private readonly _rejectedRateLimits = new Map<string, NonNullable<SessionState['rateLimit']>>();
  // The live per-tool permission prompts awaiting the operator (#149), oldest first.
  // Several can wait at once: parallel tool calls, sub-agents, and gateway prompts
  // (a secret run) that no turn holds. Keeping only the newest hid the older ones
  // while the server still listed them as open. See SessionState.pendingPermission.
  private readonly legacyApprovals = new Map<
    string,
    { tool: string | undefined; expiresAt: number }
  >();
  private readonly _pendingPermissions = new Map<string, PendingPermission>();
  // Prompts a turn boundary dropped. A gateway prompt outlives its turn on the
  // server, so the live pending set can bring one back (see reconcilePendingPermissions).
  // Keyed by id, with the seq of the boundary that dropped it.
  private readonly _droppedPermissions = new Map<
    string,
    { request: PendingPermission; droppedAt: number }
  >();
  // True while a turn is in flight (issue #79); see SessionState.running.
  private _running = false;
  // Background tasks (sub-agents / run_in_background) still open in the current
  // turn, keyed by task id. A `run_in_background` dispatch returns its tool_call
  // immediately, so the turn's first `result` fires while the task runs on and the
  // backend re-invokes with a later `result` once it finishes. While any task is
  // open, an intervening `result` must NOT clear `_running` — see the `result`
  // case. Cleared on a new turn starting and on a terminal `status` — but NOT on a
  // `result`, which while a task is open is a checkpoint rather than the turn's end.
  private readonly _openTasks = new Set<string>();
  // The open streaming block, if the last event was text/thinking. `blockId`
  // null = a `text` block; non-null = a `thinking` block keyed by its blockId.
  private active: { msg: AgentTextMessage; blockId: string | null } | null = null;
  // tool id → its message, so a `tool_result` can update the matching `tool_call`.
  private readonly toolsById = new Map<string, ToolCallMessage>();
  // The most-recent open `Skill` tool call awaiting its injected body. Claude Code
  // delivers the SKILL.md body as a synthetic `user` turn (→ `skill` event) right
  // after the Skill tool_call + its ack, with no id linking the two on the stream —
  // so we correlate by position: set here when a Skill call opens, consumed by the
  // next `skill` event, and cleared on any intervening boundary so a later stray
  // synthetic turn can't attach to a stale call.
  private _pendingSkillToolId: string | null = null;
  // Skill tool ids whose ack (`tool_result`) has landed but whose work runs on as
  // the rest of the turn (a skill launches sub-agents, then reports). The Skill tool
  // otherwise flips to `completed` the instant its "Launching skill…" ack arrives,
  // so its card would never pulse. Keep those cards `running` until the turn truly
  // ends (its `result` with no open background tasks), then settle them.
  private readonly _openSkillTools = new Set<string>();

  /**
   * Fold one canonical event into the transcript. `seq` is the monotonic order
   * key (ids, dedup, accumulation); `ts` is the real persist time (epoch ms, the
   * store's `created_at`, #32) used for the display `createdAt`/`startedAt`/
   * `completedAt`. `ts` defaults to `seq` so a frame WITHOUT it (older server /
   * asymmetric rollout) falls back to the previous `seq`-as-time proxy.
   */
  apply(seq: number, event: AgentEvent, ts: number = seq): void {
    if (
      event.t === 'prompt' ||
      event.t === 'session' ||
      event.t === 'task' ||
      event.t === 'result' ||
      event.t === 'interrupted' ||
      event.t === 'status'
    ) {
      this._activitySeq = seq;
    }
    // The Skill→body correlation survives ONLY the [Skill `tool_call`] →
    // [`tool_result`] → [`skill`] sequence: any other event invalidates a pending
    // body so a stale one can't capture a later synthetic turn (a new turn, an
    // interrupt, a mid-turn permission/choices prompt, agent prose, …). `tool_call`
    // is excluded because `openTool` sets/clears it based on the tool name.
    if (event.t !== 'tool_result' && event.t !== 'skill' && event.t !== 'tool_call') {
      this._pendingSkillToolId = null;
    }
    switch (event.t) {
      case 'dev_servers_changed':
        this._devServers = event.devServers;
        break;
      case 'session':
        this._sessionId = event.id;
        this._model = event.model;
        // A fresh-session bind is the start of its first turn (#79); a new turn
        // can't carry a stale permission prompt from a prior one (#149).
        this.dropPendingPermissions(seq);
        this._status = 'running';
        this._running = true;
        this._openTasks.clear(); // a fresh turn starts with no outstanding tasks
        break;
      case 'status':
        this._status = event.state;
        if (event.state === 'running') this._running = true;
        this.removeDependencyStatus();
        if (event.state === 'awaiting_dependency' && event.message !== undefined) {
          const message: DependencyStatusMessage = {
            kind: 'dependency-status',
            id: `dependency-status-${String(seq)}`,
            createdAt: ts,
            text: event.message,
          };
          this.appendMessage(message);
        }
        // A `completed`/`crashed` status is the AUTHORITATIVE turn-end marker: a
        // backend emits it only when a turn truly ends (for ACP, once the prompt
        // settles; see `acp-backend.ts`). So clear `running` and drain the open-task
        // set UNCONDITIONALLY here — mirroring the server's `deriveSessionStatus`, which
        // returns on a `status` regardless of open tasks. (The `result` case keeps its
        // `_openTasks` guard because an intra-turn `result` while a task runs is a
        // checkpoint, not the end — but a terminal `status` never is.) The prior
        // `_openTasks.size === 0` guard here made `running` STICK whenever the reducer
        // missed a `task ended` (a dropped/streamed-past event): the set never drained,
        // so the turn-end status was ignored and the indicator hung forever.
        if (event.state === 'completed' || event.state === 'crashed') {
          this._settledSeq = seq;
          this.active = null; // turn end closes the open streaming block (mirror `result`)
          this._running = false;
          this._openTasks.clear(); // the turn ended; its background tasks are over
          this.settleOpenSkillTools(ts);
          this.dropPendingPermissions(seq);
        }
        break;
      case 'text':
        this.appendText(seq, ts, event.delta, event.parentToolId);
        break;
      case 'notice': {
        this.active = null;
        if (event.secretApproval) {
          this.clearPermissionFor(event.secretApproval.id);
          this.emitAgentEvent(seq, ts, event);
          break;
        }
        if (event.changeSubmission) {
          this.emitAgentEvent(seq, ts, event);
          break;
        }
        // Older servers persisted their internal approval instructions as chat notices.
        const legacyApproval =
          /^Secret tool approval ([a-f0-9-]{36}) was (approved|denied)\. Nothing was executed by answering the card\. (.+)$/.exec(
            event.text,
          );
        const legacyApprovalId = legacyApproval?.[1];
        const legacyApproved = legacyApproval?.[2] === 'approved';
        const legacyInstruction = legacyApproval?.[3];
        const knownLegacyInstruction = legacyApproved
          ? legacyInstruction ===
              'If the operation is still needed, retry the exact original tool request; its approval is single-use and valid for five minutes.' ||
            legacyInstruction ===
              'The selected session approval was saved; continue only the original authorized action.' ||
            legacyInstruction ===
              'The selected project approval was saved; continue only the original authorized action.'
          : legacyInstruction === 'Do not retry this operation without a new user instruction.';
        if (
          legacyApprovalId &&
          knownLegacyInstruction &&
          event.role !== 'operator' &&
          !event.clientRequestId
        ) {
          const pending =
            this._pendingPermissions.get(legacyApprovalId) ??
            this._droppedPermissions.get(legacyApprovalId)?.request;
          if (
            !pending ||
            pending.tool === 'verity_secret_run' ||
            pending.tool === 'verity_http_request'
          ) {
            this.clearPermissionFor(legacyApprovalId);
            if (legacyApproved) {
              this.legacyApprovals.set(legacyApprovalId, {
                tool: pending?.tool,
                expiresAt: ts + 5 * 60_000,
              });
            }
            break;
          }
        }
        if (event.role === 'operator') {
          this.appendMessage({
            kind: 'user-text',
            id: `notice-${String(seq)}`,
            localId: event.clientRequestId ?? null,
            createdAt: ts,
            text: event.text,
          });
        } else {
          // Refiling publishes fresh metrics without adding another saved-meeting card.
          const savedLink =
            /^Meeting saved to the knowledge base: \[.*\]\(([^\n]+)\)(?:\n<!-- verity-meeting: .+ -->)?$/.exec(
              event.text,
            )?.[1];
          const previous =
            savedLink &&
            this._messages.find(
              (message) =>
                message.kind === 'agent-text' &&
                message.id.startsWith('notice-') &&
                /^Meeting saved to the knowledge base: \[.*\]\(([^\n]+)\)(?:\n<!-- verity-meeting: .+ -->)?$/.exec(
                  message.text,
                )?.[1] === savedLink,
            );
          if (previous && previous.kind === 'agent-text') {
            previous.text = event.text;
            this.messageChanged(previous);
            break;
          }
          this.appendMessage({
            kind: 'agent-text',
            id: `notice-${String(seq)}`,
            localId: null,
            createdAt: ts,
            text: event.text,
          });
        }
        break;
      }
      case 'prompt': {
        // The operator's steering prompt → a user-text message. A new turn
        // closes any open agent streaming block and marks the session running (#79).
        // It also supersedes any unanswered permission prompt (#149) — the turn it
        // belonged to is over once a fresh prompt is dispatched.
        this.active = null;
        this.dropPendingPermissions(seq);
        this._status = 'running';
        this._running = true;
        // Steering belongs to the current turn and must retain its background work.
        if (!event.steered) this._openTasks.clear();
        if (event.origin === 'secret-approval') break;
        for (const [id, approval] of this.legacyApprovals) {
          if (ts > approval.expiresAt) this.legacyApprovals.delete(id);
        }
        if (!event.origin && !event.peer && !event.steered && !event.attachments?.length) {
          const continuation =
            /^Continue after approval of (verity_secret_run|verity_http_request) \(([a-f0-9-]{36})\)\.$/.exec(
              event.text,
            );
          const id = continuation?.[2];
          const approval = id ? this.legacyApprovals.get(id) : undefined;
          if (id && approval && (!approval.tool || approval.tool === continuation?.[1])) {
            this.legacyApprovals.delete(id);
            break;
          }
        }
        const msg: UserTextMessage = {
          kind: 'user-text',
          id: `user-${String(seq)}`,
          localId: null,
          createdAt: ts,
          text: event.peer?.message ?? assistantMessageText(event.text),
          ...(event.peer
            ? {
                peer: {
                  sessionId: event.peer.sessionId,
                  projectId: event.peer.projectId,
                  label: event.peer.label,
                },
              }
            : {}),
          ...(event.attachments && event.attachments.length > 0
            ? { attachments: event.attachments }
            : {}),
          ...(event.initiatedBy ? { initiatedBy: { userId: event.initiatedBy.userId } } : {}),
        };
        this.appendMessage(msg);
        break;
      }
      case 'thinking':
        this.appendThinking(seq, ts, event.blockId, event.delta, event.parentToolId);
        break;
      case 'skill':
        this.attachSkillBody(event.text);
        break;
      case 'tool_call':
        // An approved tool now runs: clear the matching permission prompt (#149).
        this.clearPermissionFor(event.id);
        this.openTool(
          seq,
          ts,
          event.id,
          event.name,
          event.input,
          event.parentToolId,
          event.title,
          event.source,
        );
        break;
      case 'tool_result':
        if (this._pendingSkillToolId !== null && event.id !== this._pendingSkillToolId) {
          this._pendingSkillToolId = null;
        }
        // A result for the parked tool also resolves its prompt (e.g. the tool ran,
        // or a deny short-circuited to an error result for that id) (#149).
        this.clearPermissionFor(event.id);
        this.completeTool(ts, event.id, event.output, event.isError);
        break;
      case 'permission':
        // The mid-turn runner paused on a tool (#27/#149): surface the live
        // approve/deny prompt. Closes the open streaming block like any boundary
        // event. `id` is the tool_use_id (the decision POST's path key).
        this.active = null;
        this._droppedPermissions.delete(event.id);
        this._pendingPermissions.set(event.id, {
          toolUseId: event.id,
          tool: event.tool,
          input: event.input,
          riskClass: event.riskClass,
          createdAt: ts,
          ...(event.secretSource && { secretSource: event.secretSource }),
          ...(event.grantChannel !== undefined ? { grantChannel: event.grantChannel } : {}),
        });
        break;
      case 'result':
        this.active = null; // turn end closes the open block
        // A `result` while a background task is still open is an intra-turn
        // checkpoint, not the turn's end — the backend re-invokes with a later
        // `result` once the task finishes. Only clear `running` when nothing is
        // outstanding, so the screen doesn't flip to "stopped" mid-turn (#79).
        if (this._openTasks.size === 0) {
          this._settledSeq = seq;
          this._running = false;
          // The turn truly ended — settle Skill cards kept pulsing during the review.
          this.settleOpenSkillTools(ts);
        }
        // The turn ended — no permission can still be pending (the runner
        // fail-safe-denies any un-answered prompt before the turn settles) (#149).
        this.dropPendingPermissions(seq);
        this.accrueResult(event.usage, event.permissionDenials);
        break;
      case 'task':
        // Background task lifecycle (sub-agent / run_in_background). Track the open
        // set so an intra-turn `result` doesn't clear `running` (see the `result`
        // case). Not a transcript row and not a streaming boundary — leave `active`
        // untouched so it doesn't fragment an open text/thinking block.
        if (event.phase === 'started') {
          this._openTasks.add(event.id);
          this._running = true;
        } else if (event.phase === 'ended') this._openTasks.delete(event.id);
        break;
      case 'rate_limit': {
        // Track the latest provider rate-limit status as session state (the screen
        // shows a single banner only when it's not `allowed`) — NOT a per-turn
        // transcript row, which was noise. Closes the open block like any other
        // boundary event.
        this.active = null;
        // This single state slot drives the provider-wide session banner. Keep
        // model-scoped events in the canonical log/detail projection, but do not
        // let them replace or clear the all-models live banner.
        if (event.scope !== undefined && event.scope !== 'all_models') break;
        const observedSeconds = Math.floor(ts / 1000);
        for (const [storedKey, stored] of this._rejectedRateLimits) {
          if (stored.resetsAt <= observedSeconds) this._rejectedRateLimits.delete(storedKey);
        }
        const next = {
          status: event.status,
          resetsAt: event.resetsAt,
          window: event.window,
          ...(event.usedPercent !== undefined ? { usedPercent: event.usedPercent } : {}),
          providerLabel: event.providerLabel ?? 'Claude',
        };
        const key = `${next.providerLabel}\u0000${next.window}`;
        if (next.status === 'allowed') this._rejectedRateLimits.delete(key);
        else this._rejectedRateLimits.set(key, next);
        while (this._rejectedRateLimits.size > MAX_TRACKED_RATE_LIMITS) {
          let oldestKey: string | undefined;
          let oldestReset = Number.POSITIVE_INFINITY;
          for (const [storedKey, stored] of this._rejectedRateLimits) {
            if (stored.resetsAt < oldestReset) {
              oldestKey = storedKey;
              oldestReset = stored.resetsAt;
            }
          }
          if (oldestKey === undefined) break;
          this._rejectedRateLimits.delete(oldestKey);
        }
        this._rateLimit = this._rejectedRateLimits.values().next().value ?? next;
        break;
      }
      case 'choices': {
        // A decision point (issue #97) → its own message the screen renders as
        // tappable chips. Closes the open streaming block like any boundary event.
        this.active = null;
        const msg: ChoicesMessage = {
          kind: 'choices',
          id: `choices-${String(seq)}`,
          createdAt: ts,
          ...(event.question !== undefined ? { question: event.question } : {}),
          options: event.options.map((o) => ({ ...o })),
          multiSelect: event.multiSelect ?? false,
        };
        this.appendMessage(msg);
        break;
      }
      case 'automation_proposal': {
        this.active = null;
        const msg: AutomationProposalMessage = {
          kind: 'automation-proposal',
          id: `automation-proposal-${String(seq)}`,
          createdAt: ts,
          proposal: event.proposal,
        };
        this.appendMessage(msg);
        break;
      }
      case 'interrupted':
        this._settledSeq = seq;
        // The operator stopped the turn (#79): a terminal marker that ENDS the
        // turn. Render as an `agent-event` row, clear the running flag, settle any
        // pulsing Skill card, and drop any unanswered permission prompt — the turn
        // it belonged to is over (#149).
        this._running = false;
        this.settleOpenSkillTools(ts);
        this.dropPendingPermissions(seq);
        this.emitAgentEvent(seq, ts, event);
        break;
      case 'tasks_updated':
        // The operator's own panel edits are visible where they were made; only
        // what the agent did to the list is worth a line in the transcript.
        if (event.origin === 'agent') this.emitAgentEvent(seq, ts, event);
        break;
      case 'merged':
        // The operator merged the session's PR: a transcript-only "Merged PR #N"
        // marker (no turn, no agent reply). Render it as an `agent-event` row. Does
        // NOT touch `running`: a merge is an out-of-band operator action, so the marker
        // neither starts nor ends a turn. It CAN land mid-turn (the operator may merge
        // while the agent is streaming); like the other agent-event markers it then
        // closes the open text block, so the reply renders as two bubbles around the
        // marker — the honest chronological placement of when the merge happened.
        this.emitAgentEvent(seq, ts, event);
        break;
      case 'mcp_app': {
        this.active = null;
        const previous = this._messages.find(
          (message) =>
            message.kind === 'agent-event' &&
            message.event.t === 'mcp_app' &&
            message.event.appId === event.appId,
        );
        // A card is created once per tool call with a fresh appId. Later events with
        // the same appId were written by older servers for calls made from inside the
        // app; they carried that call's answer, not the card's tool result, and
        // replacing the card re-rendered it and handed the view the wrong result.
        if (previous === undefined) this.emitAgentEvent(seq, ts, event);
        break;
      }
      case 'compaction':
      case 'error':
      case 'raw':
        // Lifecycle/system events render as their own `agent-event` message
        // (Happy's AgentEventBlock); they also close the open streaming block.
        // These happen MID-turn and do NOT end it — in particular `error` is the
        // adapter's per-line/per-block diagnostic (a corrupt NDJSON line, schema
        // drift), not a turn terminator; the stream and the turn continue. A real
        // run failure surfaces via the conductor's `onTurnError` log, not a
        // canonical `error` event. So none of these clear the running flag.
        if (!shouldRenderAgentEvent(event)) break;
        if (event.t === 'error' && this.foldRepeatedError(ts, event)) break;
        this.emitAgentEvent(seq, ts, event);
        break;
      case 'diagnostic':
        // Technical metadata belongs in session diagnostics, not the chat transcript.
        break;
      default:
        // tool_call_start is rendered in a later slice. Any such event closes the
        // open streaming block so the next text/thinking delta starts a fresh message.
        this.active = null;
    }
  }

  private removeDependencyStatus(): void {
    for (let i = this._messages.length - 1; i >= 0; i -= 1) {
      if (this._messages[i]?.kind === 'dependency-status') {
        this._messages.splice(i, 1);
        this.publishedMessages = undefined;
      }
    }
  }

  applyFrame(frame: StreamEventFrame): void {
    // `ts` is optional on the wire (#32, back-compat): when absent, `apply`
    // defaults it to `seq` — the previous `seq`-as-time proxy.
    this.apply(frame.seq, frame.event, frame.ts);
  }

  private appendText(seq: number, ts: number, delta: string, parentToolId?: string): void {
    // Coalesce only within the same context: a top-level delta must not merge into
    // an open SUB-agent block (or vice-versa), or the two would render as one.
    if (
      this.active &&
      this.active.blockId === null &&
      this.active.msg.parentToolId === parentToolId
    ) {
      this.messageChanged(this.active.msg);
      this.active.msg.text += delta;
      return;
    }
    const msg: AgentTextMessage = {
      kind: 'agent-text',
      id: `text-${String(seq)}`,
      localId: null,
      createdAt: ts,
      text: delta,
      ...(parentToolId !== undefined ? { parentToolId } : {}),
    };
    this.appendMessage(msg);
    this.active = { msg, blockId: null };
  }

  private appendThinking(
    seq: number,
    ts: number,
    blockId: string,
    delta: string,
    parentToolId?: string,
  ): void {
    if (
      this.active &&
      this.active.blockId === blockId &&
      this.active.msg.parentToolId === parentToolId
    ) {
      this.messageChanged(this.active.msg);
      this.active.msg.text += delta;
      return;
    }
    // Headless `claude -p` delivers thinking blocks with an EMPTY body (only a
    // signature, kept for resume) — the content isn't exposed in the stream. So a
    // new thinking block with no text would render a "Thinking" chip that expands
    // to nothing (pure noise) AND, as its own message, break a run of tool calls
    // into separate cards. Drop it: emit no message, just close any open block
    // (a boundary), exactly like an unrendered event. A non-empty thinking block
    // (e.g. if a future runtime exposes the content) still renders — it falls
    // through to create the message below as normal.
    if (delta.trim().length === 0) {
      this.active = null;
      return;
    }
    const msg: AgentTextMessage = {
      kind: 'agent-text',
      // Keyed by `seq` (unique per event), not `blockId`: a blockId that
      // reappears after a boundary event would otherwise yield a duplicate id
      // (React-key collision in the renderer). Accumulation keys off the live
      // `active.blockId`, not this id, so uniqueness here is free.
      id: `think-${String(seq)}`,
      localId: null,
      createdAt: ts,
      text: delta,
      isThinking: true,
      ...(parentToolId !== undefined ? { parentToolId } : {}),
    };
    this.appendMessage(msg);
    this.active = { msg, blockId };
  }

  private openTool(
    _seq: number,
    ts: number,
    id: string,
    name: string,
    input: unknown,
    parentToolId?: string,
    title?: string,
    source?: string,
  ): void {
    this.active = null; // a tool boundary closes any open text/thinking block
    // Track a `Skill` call so the injected body that follows (a `skill` event) can
    // fold into this card; any OTHER tool means that body isn't coming next.
    this._pendingSkillToolId = name === 'Skill' ? id : null;
    const msg: ToolCallMessage = {
      kind: 'tool-call',
      id: `tool-${id}`,
      localId: null,
      createdAt: ts,
      tool: {
        name,
        ...(title ? { title } : {}),
        ...(source ? { source } : {}),
        state: 'running',
        input,
        createdAt: ts,
        startedAt: ts,
        completedAt: null,
        description: null,
      },
      children: [],
      ...(parentToolId !== undefined ? { parentToolId } : {}),
    };
    this.appendMessage(msg);
    this.toolsById.set(id, msg);
  }

  /** Clear the live permission prompt (#149) iff it's the one for this tool id — so
   * the matching `tool_call`/`tool_result` (the parked tool actually running, or its
   * deny short-circuiting to an error result) dismisses it, while an unrelated tool's
   * event leaves a still-pending prompt for a DIFFERENT tool untouched. */
  private clearPermissionFor(id: string): void {
    this._pendingPermissions.delete(id);
    this._droppedPermissions.delete(id);
  }

  /** A turn boundary ends every prompt a turn held; gateway prompts may survive it. */
  private dropPendingPermissions(seq: number): void {
    for (const [id, request] of this._pendingPermissions) {
      this._droppedPermissions.set(id, { request, droppedAt: seq });
    }
    this._pendingPermissions.clear();
  }

  /** The prompt the operator answers next: the oldest still waiting. */
  private get currentPermission(): PendingPermission | undefined {
    return this._pendingPermissions.values().next().value;
  }

  private completeTool(ts: number, id: string, output: unknown, isError: boolean): void {
    this.active = null;
    const msg = this.toolsById.get(id);
    if (!msg) return; // orphan result with no matching call — ignore, don't crash
    this.messageChanged(msg);
    msg.tool.result = output;
    if (msg.tool.name === 'Skill' && !isError) {
      // A skill's "Launching skill…" ack lands immediately, but the review runs on
      // as the rest of the turn. Keep the card `running` (pulsing) until the turn
      // settles — see the `_openSkillTools` flush in the `result` case. The result
      // is still recorded above; only the state/timestamp wait.
      this._openSkillTools.add(id);
      return;
    }
    msg.tool.state = isError ? 'error' : 'completed';
    msg.tool.completedAt = ts;
  }

  /** Settle any Skill cards held `running` across the turn ({@link _openSkillTools})
   * once the turn truly ends — mirrors the `_running` clear (no open background
   * tasks), so a card stops pulsing exactly when the session does. */
  private settleOpenSkillTools(ts: number): void {
    for (const id of this._openSkillTools) {
      const msg = this.toolsById.get(id);
      if (msg && msg.tool.state === 'running') {
        this.messageChanged(msg);
        msg.tool.state = 'completed';
        msg.tool.completedAt = ts;
      }
    }
    this._openSkillTools.clear();
  }

  /** Fold a skill's injected body into the `Skill` card it belongs to (correlated
   * by {@link _pendingSkillToolId}). A `skill` event with no pending call — a
   * non-skill synthetic turn ("Continue…", a tool-retry nudge) that reached the
   * adapter's synthetic path — renders nothing, preserving the no-leak guarantee. */
  private attachSkillBody(text: string): void {
    const id = this._pendingSkillToolId;
    this._pendingSkillToolId = null; // consumed (or dropped): one body per call
    if (id === null) return;
    // An empty/whitespace body (e.g. a preamble-only synthetic turn) carries
    // nothing to reveal — leave `skillBody` unset so the card isn't made pointlessly
    // expandable with a blank detail pane.
    if (text.trim().length === 0) return;
    const msg = this.toolsById.get(id);
    if (msg) {
      this.messageChanged(msg);
      msg.tool.skillBody = text;
    }
  }

  /** Fold a turn's `result` into the live session totals — the client-side
   * mirror of the server's `aggregateUsage` (§13a), so the UI shows running
   * token cost + denied tools without a REST round-trip. */
  private accrueResult(
    usage: {
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheCreationTokens: number;
    },
    permissionDenials: readonly PermissionDenial[] | undefined,
  ): void {
    this._usage.inputTokens += usage.inputTokens;
    this._usage.outputTokens += usage.outputTokens;
    this._usage.cacheReadTokens += usage.cacheReadTokens;
    this._usage.cacheCreationTokens += usage.cacheCreationTokens;
    this._usage.turns += 1;
    if (permissionDenials) this._permissionDenials.push(...permissionDenials);
  }

  /** Push a lifecycle/system event as a standalone `agent-event` message, closing
   * the open streaming block. The canonical event is carried verbatim; the UI
   * turns it into a display descriptor (see `ui/agentEvent`). */
  private emitAgentEvent(seq: number, ts: number, event: AgentEvent): void {
    this.active = null;
    this.appendMessage({
      kind: 'agent-event',
      id: `event-${String(seq)}`,
      createdAt: ts,
      event,
    });
  }

  /** One outage reaches the transcript through several layers — the adapter's
   * error, the backend's transport failure, the conductor's crash row — and a
   * resend during the outage adds more. Rows that read the same collapse into
   * the first with a count, so the chat shows the failure once. Anything in
   * between (a reply, the operator's resend) keeps them apart. */
  private foldRepeatedError(ts: number, event: AgentEvent & { t: 'error' }): boolean {
    const index = this._messages.length - 1;
    const last = this._messages[index];
    if (last?.kind !== 'agent-event' || last.event.t !== 'error') return false;
    const previous = agentEventDescriptor(last.event);
    const next = agentEventDescriptor(event);
    if (previous.kind !== next.kind || previous.label !== next.label) return false;
    if (previous.detail !== next.detail) return false;
    this.active = null;
    // Replace rather than mutate: the published snapshot of `last` is cached.
    this._messages[index] = {
      ...last,
      createdAt: ts,
      event,
      repeatCount: (last.repeatCount ?? 1) + 1,
    };
    this.publishedMessages = undefined;
    return true;
  }

  get sessionId(): string | undefined {
    return this._sessionId;
  }
  get model(): string | undefined {
    return this._model;
  }
  get status(): AgentStatus | undefined {
    return this._status;
  }
  /** Restore published identities after canonical history replay. Payload objects
   * remain reference-compared: replay uses the same retained event frames, and a
   * new payload must never disappear behind an unchanged memoized row. */
  reuseMessageSnapshots(previous: readonly Message[]): void {
    const previousById = new Map(previous.map((message) => [message.id, message]));
    const current = this.messages;
    const shared = current.map((message, index) => {
      const old = previousById.get(message.id);
      if (old === undefined || !samePublishedMessage(message, old)) return message;
      const working = this._messages[index];
      if (working !== undefined) this.messageSnapshots.set(working, old);
      return old;
    });
    this.publishedMessages =
      shared.length === previous.length &&
      shared.every((message, index) => message === previous[index])
        ? (previous as Message[])
        : shared;
  }

  get messages(): readonly Message[] {
    if (this.publishedMessages === undefined) {
      this.publishedMessages = this._messages.map((message) => {
        const cached = this.messageSnapshots.get(message);
        if (cached !== undefined) return cached;
        // Sharing the working tool object lets a later result silently mutate an
        // already-rendered snapshot, so memoized rows would miss the update.
        const snapshot: Message =
          message.kind === 'tool-call'
            ? { ...message, tool: { ...message.tool }, children: [...message.children] }
            : { ...message };
        this.messageSnapshots.set(message, snapshot);
        return snapshot;
      });
    }
    return this.publishedMessages;
  }
  get usage(): Readonly<UsageTotals> {
    return this._usage;
  }
  get permissionDenials(): readonly PermissionDenial[] {
    return this._permissionDenials;
  }
  get pendingPermission(): PendingPermission | undefined {
    const current = this.currentPermission;
    return current ? { ...current } : undefined;
  }
  /** Every prompt still waiting, oldest first. */
  get pendingPermissionIds(): string[] {
    return [...this._pendingPermissions.keys()];
  }
  get running(): boolean {
    return this._running;
  }

  /** Lifecycle watermark: transcript and administrative updates do not restart work. */
  get activitySeq(): number {
    return this._activitySeq;
  }

  get settledSeq(): number {
    return this._settledSeq;
  }

  get hasOpenTasks(): boolean {
    return this._openTasks.size > 0;
  }

  clearRateLimit(): void {
    this._rejectedRateLimits.clear();
    this._rateLimit = undefined;
  }

  /** Drop the live prompt for `toolUseId` once the SERVER has settled it — the
   * decision POST returned `decided: true` (the runner consumed the allow/deny) or
   * 404 (nothing pending under that id any more). In both cases the card can never
   * become actionable again, so it must not wait for a stream event to dismiss it:
   * a turn that dies between the prompt and its `tool_call`/`tool_result` never
   * emits one, leaving an "approve/deny" card the operator taps forever. */
  resolvePermission(toolUseId: string): void {
    const wasPending = this._pendingPermissions.has(toolUseId);
    this.clearPermissionFor(toolUseId);
    if (wasPending && this._pendingPermissions.size === 0 && this._status === 'awaiting_input') {
      this._status = 'running';
      this._running = true;
    }
  }

  /** Restore a server-confirmed detached approval without reopening a completed turn. */
  restorePendingPermission(permission: PendingPermission): void {
    const existing = this._pendingPermissions.get(permission.toolUseId);
    if (!existing) this._pendingPermissions.set(permission.toolUseId, { ...permission });
    else if (!existing.secretSource && permission.secretSource)
      this._pendingPermissions.set(permission.toolUseId, {
        ...existing,
        secretSource: permission.secretSource,
      });
  }

  /** Reconcile a replayed permission card with the server's live pending set.
   * Permission prompts are durable transcript events, while their decisions are
   * delivered over the runner control channel. After a remount, replay can
   * therefore recreate an already-answered card unless the live pending set
   * explicitly retires it. In the other direction, a gateway prompt outlives the
   * turn whose end dropped it here; while the server still lists it, it is open
   * and must stay answerable in the session, not only on Home. */
  reconcilePendingPermissions(
    toolUseIds: readonly string[],
    /** The prompts to retire; by default every one the live set no longer lists. */
    retire?: readonly string[],
    /** The newest seq the server had seen when it took the live set. */
    throughSeq = Number.POSITIVE_INFINITY,
  ): void {
    const live = new Set(toolUseIds);
    let revived = false;
    for (const id of retire ?? this.pendingPermissionIds.filter((id) => !live.has(id))) {
      this.resolvePermission(id);
    }
    for (const [id, { request, droppedAt }] of this._droppedPermissions) {
      // A snapshot from before the boundary still lists a prompt the turn's end
      // denied; only a later one can say it outlived the turn.
      if (droppedAt > throughSeq) continue;
      this._droppedPermissions.delete(id);
      if (!live.has(id)) continue;
      this._pendingPermissions.set(id, request);
      revived = true;
    }
    // A revived prompt is older than any raised since its turn ended; keep the
    // oldest first so the operator answers in the order the agent asked.
    if (revived) {
      const ordered = [...this._pendingPermissions.values()].sort(
        (a, b) => a.createdAt - b.createdAt,
      );
      this._pendingPermissions.clear();
      for (const request of ordered) this._pendingPermissions.set(request.toolUseId, request);
    }
  }

  get state(): SessionState {
    return {
      sessionId: this._sessionId,
      model: this._model,
      status: this._status,
      messages: this.messages as Message[],
      ...(this._devServers !== undefined ? { devServers: this._devServers } : {}),
      usage: { ...this._usage },
      permissionDenials: [...this._permissionDenials],
      rateLimit: this._rateLimit ? { ...this._rateLimit } : undefined,
      pendingPermission: this.pendingPermission,
      running: this._running,
    };
  }
}

/** Reduce a sequence of event frames into a session's state (convenience). */
export function reduceFrames(frames: Iterable<StreamEventFrame>): SessionState {
  const reducer = new SessionReducer();
  for (const frame of frames) reducer.applyFrame(frame);
  return reducer.state;
}

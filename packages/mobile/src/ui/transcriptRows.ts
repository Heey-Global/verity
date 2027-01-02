import { mockupRoundView } from './mockups.js';
import { shownPreviewView } from './previews.js';
import { qaAssignmentView } from './qaAssignment.js';
import type { Message, ToolCallMessage } from '../happy/message.js';
import { PRESENT_PLAN_TOOL, START_PLANNING_TOOL, planningToolName } from '@verity/events';

import { planProposal, planView, type PlanView } from './plan.js';

/**
 * Transcript row grouping (pure → unit-testable). The session chat list renders
 * a {@link Row} per item. Grouping is a pure view concern over the canonical
 * message list, kept out of the React screen so the rules are tested without
 * rendering. It does three things (Claude-app style):
 *  - collapse a RUN of consecutive `tool-call` messages into one group row;
 *  - nest a SUB-agent's whole subtree (events tagged with `parentToolId`) under
 *    its spawning Agent/Task card as a collapsible `delegated-agent` row, instead
 *    of flattening the sub-agent's tool churn into the main transcript (#98);
 *  - collapse a run of `TaskCreate`/`TaskUpdate` calls into one `todo-group`;
 *  - lift a plan snapshot out of its tool run as a `plan` checklist. Snapshots
 *    with nothing between them collapse to the newest, and only the level's last
 *    plan is `latest` — the one the screen shows open;
 *  - lift a plan presented for the operator's decision out of its tool run as a
 *    `plan-proposal`. Only the newest is `latest`: the one an "Implement plan"
 *    decision refers to.
 */
export type Row =
  | { kind: 'message'; message: Message }
  | { kind: 'tool-group'; id: string; tools: ToolCallMessage[] }
  | { kind: 'todo-group'; id: string; tools: ToolCallMessage[] }
  | { kind: 'plan'; message: ToolCallMessage; plan: PlanView; latest: boolean }
  | { kind: 'plan-proposal'; message: ToolCallMessage; markdown: string; latest: boolean }
  | {
      kind: 'delegated-agent';
      id: string;
      parent: ToolCallMessage;
      childRows: Row[];
      /** Count of tool calls in the whole subtree — the collapsed summary. */
      toolCount: number;
    };

const TOOL_ID_PREFIX = 'tool-';

/** Todo tools that the UI consolidates into one live widget rather than N cards. */
function isTodoTool(name: string): boolean {
  return name === 'TaskCreate' || name === 'TaskUpdate';
}

/** The sub-agent attribution a message carries (only agent-text / tool-call can). */
function messageParentToolId(m: Message): string | undefined {
  return m.kind === 'agent-text' || m.kind === 'tool-call' ? m.parentToolId : undefined;
}

/** The raw tool id behind a tool message's `tool-<id>` id — the value a child's
 * `parentToolId` references. Must stay in sync with the `tool-` prefix the reducer
 * prepends in `openTool` (reducer.ts). */
function rawToolId(m: ToolCallMessage): string {
  return m.id.startsWith(TOOL_ID_PREFIX) ? m.id.slice(TOOL_ID_PREFIX.length) : m.id;
}

/** Count tool-call messages in a subtree (including nested sub-agents). `visited`
 * guards against a `parentToolId` cycle in untrusted wire input. */
function countTools(
  messages: readonly Message[],
  childrenByParent: Map<string, Message[]>,
  visited: ReadonlySet<string>,
): number {
  let n = 0;
  for (const m of messages) {
    if (m.kind === 'tool-call') {
      n += 1;
      const rawId = rawToolId(m);
      const kids = childrenByParent.get(rawId);
      if (kids && !visited.has(rawId)) {
        n += countTools(kids, childrenByParent, new Set(visited).add(rawId));
      }
    }
  }
  return n;
}

/** Build the rows for one level (top-level, or a delegation's children). `visited`
 * is the set of parent ids already being expanded on this path — re-encountering
 * one (a cycle) renders it as a plain tool instead of recursing forever. */
function buildRows(
  messages: readonly Message[],
  childrenByParent: Map<string, Message[]>,
  visited: ReadonlySet<string>,
): Row[] {
  const rows: Row[] = [];
  let toolRun: ToolCallMessage[] = [];
  let todoRun: ToolCallMessage[] = [];
  // Rows before this index belong to an earlier planning round.
  let roundStart = 0;
  // A group's key is derived from its LAST member, not its first. History scroll-up
  // prepends an OLDER page, which extends a boundary run at its HEAD — keying by the
  // first tool would change the key of an already-rendered group (its new head is an
  // older tool), and FlashList's maintainVisibleContentPosition loses that anchor →
  // the transcript jumps. The last member is stable across a prepend, so the anchored
  // row keeps its key and the viewport stays pinned. (It's also the tool the collapsed
  // ToolGroup/TodoGroup shows as its headline, so key and visible identity match.) The
  // trade: a live run growing at the TAIL re-keys per streamed tool (a cheap remount of
  // a small collapsed row, while pinned at the bottom) — acceptable vs. the scroll jump.
  const flushTools = (): void => {
    if (toolRun.length > 0) {
      rows.push({
        kind: 'tool-group',
        id: `tools:${toolRun[toolRun.length - 1]?.id ?? ''}`,
        tools: toolRun,
      });
      toolRun = [];
    }
  };
  const flushTodos = (): void => {
    if (todoRun.length > 0) {
      rows.push({
        kind: 'todo-group',
        id: `todos:${todoRun[todoRun.length - 1]?.id ?? ''}`,
        tools: todoRun,
      });
      todoRun = [];
    }
  };
  const flushAll = (): void => {
    flushTools();
    flushTodos();
  };

  for (const m of messages) {
    if (m.kind !== 'tool-call') {
      flushAll();
      rows.push({ kind: 'message', message: m });
      continue;
    }
    // A presented mockup round is the agent's message to the reviewer; folded into
    // a tool group the build would wait on screens nobody can see. A shown preview is
    // what the whole turn was for.
    if (
      qaAssignmentView(m.tool) ||
      mockupRoundView(m.tool, undefined) ||
      shownPreviewView(m.tool)
    ) {
      flushAll();
      rows.push({ kind: 'message', message: m });
      continue;
    }
    const rawId = rawToolId(m);
    const kids = childrenByParent.get(rawId);
    if (kids && kids.length > 0 && !visited.has(rawId)) {
      // A delegation: collapse its whole subtree under one card.
      flushAll();
      const nextVisited = new Set(visited).add(rawId);
      rows.push({
        kind: 'delegated-agent',
        id: `agent:${m.id}`,
        parent: m,
        childRows: buildRows(kids, childrenByParent, nextVisited),
        toolCount: countTools(kids, childrenByParent, nextVisited),
      });
      continue;
    }
    // A new planning round makes every earlier plan history: its decision is made.
    if (m.tool.state === 'completed' && planningToolName(m.tool.name) === START_PLANNING_TOOL) {
      flushAll();
      roundStart = rows.length;
      rows.push({ kind: 'message', message: m });
      continue;
    }
    const proposal = planProposal(m.tool);
    const plan = planView(m.tool);
    if (proposal !== null) {
      flushAll();
      rows.push({ kind: 'plan-proposal', message: m, markdown: proposal, latest: false });
    } else if (plan !== null) {
      flushAll();
      const row: Row = { kind: 'plan', message: m, plan, latest: false };
      if (rows[rows.length - 1]?.kind === 'plan') rows[rows.length - 1] = row;
      else rows.push(row);
    } else if (isTodoTool(m.tool.name)) {
      flushTools();
      todoRun.push(m);
    } else {
      flushTodos();
      toolRun.push(m);
    }
  }
  flushAll();
  markLatest(rows, 'plan');
  markLatest(rows, 'plan-proposal', roundStart);
  return rows;
}

function markLatest(rows: Row[], kind: 'plan' | 'plan-proposal', from = 0): void {
  for (let i = rows.length - 1; i >= from; i--) {
    const row = rows[i];
    if (row?.kind === kind) {
      rows[i] = { ...row, latest: true };
      return;
    }
  }
}

/** A native mode request cannot replace a Verity questionnaire in the same round. */
export function currentPlanProposal(messages: readonly Message[]): ToolCallMessage | undefined {
  let native: ToolCallMessage | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.kind !== 'tool-call') continue;
    if (
      message.tool.state === 'completed' &&
      planningToolName(message.tool.name) === START_PLANNING_TOOL
    )
      break;
    if (planProposal(message.tool) !== null) {
      if (message.tool.name !== 'ExitPlanMode') return message;
      native ??= message;
    }
  }
  return native;
}

/** Group a flat message list into renderable rows (see {@link Row}). Order is
 * preserved; sub-agent children are lifted out of the top level and nested under
 * their dispatch. A child whose parent isn't present (it hasn't streamed in yet,
 * or was dropped) falls back to the top level so it is never lost. */
export function groupRows(messages: readonly Message[], previousRows: readonly Row[] = []): Row[] {
  // The set of tool ids that actually exist as messages — a parent must be real
  // for its children to nest (else the child is an orphan, kept at top level).
  const toolIds = new Set<string>();
  for (const m of messages) {
    if (m.kind === 'tool-call') toolIds.add(rawToolId(m));
  }
  const childrenByParent = new Map<string, Message[]>();
  for (const m of messages) {
    const parent = messageParentToolId(m);
    if (parent !== undefined && toolIds.has(parent)) {
      const arr = childrenByParent.get(parent) ?? [];
      arr.push(m);
      childrenByParent.set(parent, arr);
    }
  }
  const topLevel = messages.filter((m) => {
    const parent = messageParentToolId(m);
    return parent === undefined || !toolIds.has(parent);
  });
  const latestProposal = currentPlanProposal(messages)?.id;
  // A delegated subtree must not independently approve an older proposal.
  const selectProposal = (rows: Row[]): Row[] =>
    rows.map((row) =>
      row.kind === 'plan-proposal'
        ? { ...row, latest: row.message.id === latestProposal }
        : row.kind === 'delegated-agent'
          ? { ...row, childRows: selectProposal(row.childRows) }
          : row,
    );
  return reconcileTranscriptRows(
    selectProposal(buildRows(topLevel, childrenByParent, new Set())),
    previousRows,
  );
}

/** Reuse unchanged rows without retaining rows from previous history pages. */
export function reconcileTranscriptRows(rows: Row[], previousRows: readonly Row[]): Row[] {
  const previous = new Map(previousRows.map((row) => [rowKey(row), row]));
  const reconciled = rows.map((row): Row => {
    const old = previous.get(rowKey(row));
    if (old === undefined || old.kind !== row.kind) return row;
    switch (row.kind) {
      case 'message':
        return old.kind === 'message' && old.message === row.message ? old : row;
      case 'plan':
      case 'plan-proposal':
        return old.kind === row.kind && old.message === row.message && old.latest === row.latest
          ? old
          : row;
      case 'tool-group':
      case 'todo-group':
        return (old.kind === 'tool-group' || old.kind === 'todo-group') &&
          row.tools.length === old.tools.length &&
          row.tools.every((tool, index) => tool === old.tools[index])
          ? old
          : row;
      case 'delegated-agent': {
        if (old.kind !== 'delegated-agent') return row;
        const childRows = reconcileTranscriptRows(row.childRows, old.childRows);
        return row.parent === old.parent &&
          row.toolCount === old.toolCount &&
          childRows === old.childRows
          ? old
          : { ...row, childRows };
      }
    }
  });
  return reconciled.length === previousRows.length &&
    reconciled.every((row, index) => row === previousRows[index])
    ? (previousRows as Row[])
    : reconciled;
}

/** The stable React key for a row: the group/delegation id, else the message id. */
export function rowKey(row: Row): string {
  switch (row.kind) {
    case 'tool-group':
    case 'todo-group':
    case 'delegated-agent':
      return row.id;
    case 'message':
    case 'plan':
    case 'plan-proposal':
      return row.message.id;
  }
}

/**
 * Height class for a text-bearing row, used to keep FlashList recycling pools
 * shape-compatible. Classes get COARSER as they grow but never collapse into one
 * open bucket the way the old scheme did: its top class started at 2.4k with no ceiling,
 * so a many-screen agent turn and a ~one-screen one shared a pool and recycling the tall
 * cell into the short row left the tall native height behind — the large blank block this
 * guards against. The classes here keep splitting up to `huge`, so the residual height a
 * recycled cell can carry stays a screen or so instead of many. Codex especially produces
 * both very long turns and one-line progress notes, which is where this matters most.
 */
function lengthBucket(length: number): string {
  if (length < 320) return 'short';
  if (length < 960) return 'medium';
  if (length < 2400) return 'long';
  if (length < 6000) return 'xlong';
  if (length < 15000) return 'xxlong';
  return 'huge';
}

/**
 * FlashList recycling pool for a transcript row. Prose varies from a one-line progress
 * note to many screens of output; putting all of it in one pool lets an iOS recycled
 * cell briefly retain the height of a much longer message, which appears as a large
 * blank block between replies. Every text-bearing kind (agent prose, agent thinking,
 * and the operator's own prompts) renders at full height, so each is bucketed by text
 * length; non-text rows keep a stable per-kind pool. Collapsible tool/delegation rows
 * are additionally remounted per item at the render site so a previously-expanded cell
 * cannot carry its tall height into a collapsed one.
 */
export function rowRecycleType(row: Row): string {
  // The latest plan renders open, older ones as one line.
  if (row.kind === 'plan') return row.latest ? 'plan:open' : 'plan:closed';
  // A proposal is Markdown of any length, bucketed like prose.
  if (row.kind === 'plan-proposal') return `plan-proposal:${lengthBucket(row.markdown.length)}`;
  if (row.kind !== 'message') return row.kind;
  const message = row.message;
  if (message.kind === 'agent-text') {
    const family = message.isThinking ? 'thinking' : 'agent-text';
    return `msg:${family}:${lengthBucket(message.text.length)}`;
  }
  if (message.kind === 'user-text') return `msg:user-text:${lengthBucket(message.text.length)}`;
  return `msg:${message.kind}`;
}

/** A persisted proposal remains reviewable when its presentation is outside the loaded history. */
export function withPlanningSnapshot(
  rows: Row[],
  snapshot: { planning?: string; planningPlan?: string | null; planningRevision?: number },
): Row[] {
  const hasProposal = (items: readonly Row[]): boolean =>
    items.some((row) =>
      row.kind === 'plan-proposal'
        ? row.latest
        : row.kind === 'delegated-agent' && hasProposal(row.childRows),
    );
  const { planningPlan, planningRevision } = snapshot;
  if (
    snapshot.planning !== 'active' ||
    planningPlan == null ||
    planningRevision === undefined ||
    !Number.isSafeInteger(planningRevision) ||
    planningRevision <= 0 ||
    hasProposal(rows)
  )
    return rows;
  const message: ToolCallMessage = {
    kind: 'tool-call',
    id: `planning-snapshot:${String(planningRevision)}`,
    localId: null,
    createdAt: 0,
    children: [],
    tool: {
      name: PRESENT_PLAN_TOOL,
      state: 'completed',
      input: { plan: planningPlan },
      result: { planningRevision },
      createdAt: 0,
      startedAt: null,
      completedAt: null,
      description: null,
    },
  };
  return [...rows, { kind: 'plan-proposal', message, markdown: planningPlan, latest: true }];
}

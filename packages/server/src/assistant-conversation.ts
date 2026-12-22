import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import {
  ASSISTANT_APPROVAL_INPUT_MAX_BYTES,
  ASSISTANT_HANDOFF_DECLINED,
  ASSISTANT_TOOL,
  assistantMessageText,
  parseChoicesBlock,
  sessionHandoffRequestSchema,
  type AgentEvent,
  type AssistantApproval,
  type AssistantConversation,
  type AssistantConversationItem,
  type AssistantQuestion,
} from '@verity/events';
import type { AssistantHandoffResult, SequencedEvent } from '@verity/store';

import type { SessionStatus } from './status.js';

/** Items a device receives; older ones stay in the session transcript. */
const ASSISTANT_CONVERSATION_ITEMS = 40;

/** Matches a gateway tool by its bare name and by the `mcp__server__tool` form Claude uses. */
const isTool = (name: string, tool: string) => name === tool || name.endsWith(`__${tool}`);

export interface AssistantSessionFacts {
  status: SessionStatus;
  busy: boolean;
  /** Whether the session summary still reports its latest choices as unanswered. */
  choicesOpen: boolean;
  /** Approvals the conductor has parked, from the session summary. */
  approvals: readonly { toolUseId: string; tool: string }[];
}

type Assignment = Extract<AssistantConversationItem, { kind: 'assignment' }>;
type ProjectionItem =
  Exclude<AssistantConversationItem, Assignment> | (Assignment & { requestedSessionId?: string });
type Projection = Omit<AssistantConversation, 'availability' | 'sessionId' | 'items'> & {
  items: ProjectionItem[];
};

/**
 * The conversation projection of the assistant session's newest events.
 *
 * Ids derive from event sequence numbers, so they are stable across reads and
 * devices: a question keeps its id until it is answered, and an answer naming an
 * older id is recognised as stale. Open-or-answered comes from the session
 * summary, which already knows whether a later prompt answered the choices.
 */
export function projectAssistantConversation(
  events: readonly SequencedEvent[],
  facts: AssistantSessionFacts,
  maxItems = ASSISTANT_CONVERSATION_ITEMS,
): Projection {
  const items: ProjectionItem[] = [];
  const tools = new Map<string, number>();
  let reply: { id: string; at: number; text: string } | undefined;
  let choices: { seq: number; event: Extract<AgentEvent, { t: 'choices' }> } | undefined;
  /** Each approval's request, from its `permission` event, by approval id. */
  const requested = new Map<string, { input: unknown; tool: string; turn: number; ts: number }>();
  /** Where each handoff card's tool call sits in the log. */
  const handoffInputs = new Map<ProjectionItem, { input: unknown; turn: number }>();
  const briefingReceipts = new Map<AssistantConversationItem, string>();
  let turn = 0;
  let failed = false;
  let afterHandoff = false;
  /** The user's latest message, timed until the turn it started ends. */
  let timed: Extract<AssistantConversationItem, { kind: 'message' }> | undefined;
  const reacted = (ts: number) => {
    if (timed === undefined || timed.timing?.firstMs !== undefined) return;
    timed.timing = { ...timed.timing, firstMs: Math.max(0, ts - timed.at) };
  };

  const closeReply = () => {
    if (reply === undefined) return;
    const text = parseChoicesBlock(reply.text).text.trim();
    // Only omit a standalone acknowledgement. A mixed request can still
    // have a substantive answer after the successful handoff.
    const deliveryConfirmation =
      afterHandoff && /^(?:handed over|i handed the work over|übergeben)[.!]?$/iu.test(text);
    if (text.length > 0 && !deliveryConfirmation)
      items.push({ kind: 'reply', id: reply.id, at: reply.at, text });
    reply = undefined;
  };

  for (const { seq, ts, event } of events) {
    switch (event.t) {
      case 'prompt': {
        // A linked peer's message is not something the user said.
        if (event.peer !== undefined) break;
        if (!event.steered) turn = seq;
        closeReply();
        afterHandoff = false;
        failed = false;
        const text = assistantMessageText(event.text).trim();
        // Only stored refs: an inline legacy attachment would put its bytes in every read.
        const attachments = (event.attachments ?? []).flatMap((attachment) =>
          attachment.id === undefined
            ? []
            : [
                {
                  kind: attachment.kind,
                  mediaType: attachment.mediaType,
                  id: attachment.id,
                  ...(attachment.kind === 'file' ? { fileName: attachment.fileName } : {}),
                },
              ],
        );
        timed = undefined;
        if (text.length > 0 || attachments.length > 0) {
          timed = {
            kind: 'message',
            id: `m-${String(seq)}`,
            at: ts,
            text,
            ...(attachments.length > 0 ? { attachments } : {}),
          };
          items.push(timed);
        }
        break;
      }
      case 'text':
        if (event.parentToolId !== undefined) break;
        reacted(ts);
        reply ??= { id: `r-${String(seq)}`, at: ts, text: '' };
        reply.text += event.delta;
        break;
      case 'tool_call': {
        if (event.parentToolId !== undefined) break;
        reacted(ts);
        if (afterHandoff) closeReply();
        afterHandoff = false;
        const item = toolItem(event.name, event.input, `t-${String(seq)}`, ts);
        if (item === undefined) break;
        closeReply();
        tools.set(event.id, items.length);
        if (item.kind === 'assignment')
          handoffInputs.set(item, { input: comparableHandoffInput(event.input), turn });
        items.push(item);
        break;
      }
      case 'tool_result': {
        if (event.parentToolId !== undefined) break;
        if (afterHandoff) closeReply();
        afterHandoff = false;
        const index = tools.get(event.id);
        const item = index === undefined ? undefined : items[index];
        if (item?.kind === 'task') item.state = event.isError ? 'failed' : 'saved';
        if (item?.kind === 'assignment') {
          item.state = event.isError ? 'failed' : 'sent';
          const target = event.isError ? undefined : handoffTarget(event.output);
          if (target !== undefined) {
            closeReply();
            afterHandoff = true;
            item.sessionId = target.sessionId;
            if (target.queued) item.queued = true;
            if (target.briefingReceipt !== undefined)
              briefingReceipts.set(item, target.briefingReceipt);
          }
          if (event.isError && declinedOnCard(event.output)) item.declined = true;
        }
        if (item?.kind === 'meeting') item.state = event.isError ? 'failed' : 'ready';
        break;
      }
      case 'permission':
        if (afterHandoff) closeReply();
        afterHandoff = false;
        requested.set(event.id, { input: event.input, tool: event.tool, turn, ts });
        break;
      case 'choices':
        if (afterHandoff) closeReply();
        afterHandoff = false;
        choices = { seq, event };
        break;
      case 'result':
        if (afterHandoff) closeReply();
        afterHandoff = false;
        if (timed !== undefined)
          timed.timing = { ...timed.timing, doneMs: Math.max(0, ts - timed.at) };
        timed = undefined;
        break;
      case 'error':
        reacted(ts);
        closeReply();
        failed = true;
        items.push({ kind: 'error', id: `e-${String(seq)}`, at: ts, text: event.message });
        break;
      default:
        break;
    }
  }
  closeReply();

  const question: AssistantQuestion | null =
    facts.choicesOpen && choices !== undefined
      ? {
          id: `q-${String(choices.seq)}`,
          ...(choices.event.question !== undefined ? { question: choices.event.question } : {}),
          options: choices.event.options.map((option) => ({
            label: option.label,
            ...(option.recommended === true ? { recommended: true } : {}),
          })),
          multiSelect: choices.event.multiSelect === true,
        }
      : null;
  // One budget for all of them: the conversation is read on every change, and several
  // waiting approvals must not multiply it. Handoffs are served first, since their briefing
  // is what the budget is sized for; one that no longer fits goes without its input, and
  // the device fetches its input by approval ID.
  let budget = ASSISTANT_APPROVAL_INPUT_MAX_BYTES;
  const carried = new Set<string>();
  const byPriority = [...facts.approvals].sort(
    (a, b) =>
      Number(!isTool(a.tool, 'verity_session_handoff')) -
      Number(!isTool(b.tool, 'verity_session_handoff')),
  );
  for (const approval of byPriority) {
    const size = inputBytes(requested.get(approval.toolUseId)?.input);
    if (size === undefined || size > budget) continue;
    budget -= size;
    carried.add(approval.toolUseId);
  }
  const approvals = facts.approvals.map((approval): AssistantApproval => ({
    id: approval.toolUseId,
    tool: approval.tool,
    ...(carried.has(approval.toolUseId) ? { input: requested.get(approval.toolUseId)?.input } : {}),
  }));
  linkHandoffApprovals(items, approvals, requested, handoffInputs, briefingReceipts);
  const visible = new Set(items.slice(-maxItems));
  const active = new Set(approvals.map(({ id }) => id));
  const working = facts.busy || facts.status === 'running';
  return {
    revision: events.at(-1)?.seq ?? 0,
    state:
      approvals.length > 0 || question !== null
        ? 'needs_you'
        : working
          ? 'working'
          : failed || facts.status === 'crashed'
            ? 'failed'
            : 'idle',
    items: items.filter(
      (item) =>
        visible.has(item) ||
        (item.kind === 'assignment' &&
          item.approvalId !== undefined &&
          active.has(item.approvalId)),
    ),
    question,
    approvals,
  };
}

/** The sessions the conversation's handoff cards went to. */
export function handoffTargets(items: readonly AssistantConversationItem[]): string[] {
  return items.flatMap((item) =>
    item.kind === 'assignment' && item.sessionId !== undefined ? [item.sessionId] : [],
  );
}

/** Puts each recorded result on its handoff card. A repeated handoff to one session answers
 *  only its newest card, since the record holds the result of the newest briefing. */
export function attachHandoffResults(
  items: AssistantConversationItem[],
  recorded: readonly AssistantHandoffResult[],
): void {
  const results = new Map(recorded.map((result) => [result.target_session_id, result]));
  for (const item of [...items].reverse()) {
    if (item.kind !== 'assignment' || item.sessionId === undefined) continue;
    const result = results.get(item.sessionId);
    if (result === undefined) continue;
    results.delete(item.sessionId);
    item.result = {
      delivered: result.delivered,
      summary: result.summary,
      ...(result.blocker === null ? {} : { blocker: result.blocker }),
      at: result.at.getTime(),
    };
  }
}

/** Associates a gateway request with the corresponding tool call, regardless of
 * which event was recorded first. The full request disambiguates equal titles. */
function linkHandoffApprovals(
  items: ProjectionItem[],
  approvals: readonly AssistantApproval[],
  requested: ReadonlyMap<string, { input: unknown; tool: string; turn: number; ts: number }>,
  handoffInputs: ReadonlyMap<ProjectionItem, { input: unknown; turn: number }>,
  briefingReceipts: ReadonlyMap<AssistantConversationItem, string>,
): void {
  const active = new Set(
    approvals
      .filter((approval) => isTool(approval.tool, 'verity_session_handoff'))
      .map(({ id }) => id),
  );
  const associated = new Set<AssistantConversationItem>();
  for (const [id, request] of requested) {
    const item = toolItem(request.tool, request.input, `handoff-${id}`, request.ts);
    if (item?.kind !== 'assignment') continue;
    const calls = [...handoffInputs].filter(([, call]) => call.turn === request.turn);
    const input = comparableHandoffInput(request.input);
    const exact = calls.find(
      ([card, call]) => !associated.has(card) && isDeepStrictEqual(call.input, input),
    );
    // A successful delivery supplies a receipt over the exact briefing. Use it
    // to recover identity when a backend omitted the tool call's input.
    const receipt = handoffBriefingReceipt(input);
    const matches =
      receipt === undefined
        ? []
        : calls.filter(([card]) => !associated.has(card) && briefingReceipts.get(card) === receipt);
    const uniqueRequest =
      receipt !== undefined &&
      [...requested.values()].filter(
        (candidate) =>
          candidate.turn === request.turn &&
          isTool(candidate.tool, 'verity_session_handoff') &&
          handoffBriefingReceipt(comparableHandoffInput(candidate.input)) === receipt,
      ).length === 1;
    const delivered = uniqueRequest && matches.length === 1 ? matches[0] : undefined;
    // Some adapters emit a tool call with no input. Pair it only when the turn
    // contains exactly one handoff call and one gateway handoff request.
    const only =
      calls.length === 1 &&
      [...requested.values()].filter(
        (candidate) =>
          candidate.turn === request.turn && isTool(candidate.tool, 'verity_session_handoff'),
      ).length === 1
        ? calls[0]
        : undefined;
    const card = (exact ??
      delivered ??
      (only?.[0].kind === 'assignment' && only[0].title === '' ? only : undefined))?.[0];
    if (card?.kind === 'assignment') {
      associated.add(card);
      delete card.requestedSessionId;
      if (item.requestedSessionId !== undefined) card.requestedSessionId = item.requestedSessionId;
      card.id = item.id;
      card.project = item.project;
      card.title = item.title;
      if (active.has(id) && card.state === 'pending') card.approvalId = id;
    } else if (active.has(id)) {
      items.push({ ...item, approvalId: id });
    }
  }
  // Multiple empty tool calls cannot safely be paired with gateway requests.
  // Show the authoritative pending requests, without the anonymous placeholders.
  const activeTurns = new Set(
    [...active].flatMap((id) => {
      const request = requested.get(id);
      return request === undefined ? [] : [request.turn];
    }),
  );
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item?.kind !== 'assignment' || item.state !== 'pending' || item.title !== '') continue;
    const call = handoffInputs.get(item);
    if (call !== undefined && activeTurns.has(call.turn)) items.splice(index, 1);
  }
  for (const id of active) {
    if (!requested.has(id))
      items.push({
        kind: 'assignment',
        id: `handoff-${id}`,
        at: 0,
        project: null,
        title: '',
        state: 'pending',
        approvalId: id,
      });
  }
}

function comparableHandoffInput(input: unknown): unknown {
  const request = sessionHandoffRequestSchema.safeParse(input);
  return request.success ? request.data : input;
}

function handoffBriefingReceipt(input: unknown): string | undefined {
  if (
    typeof input !== 'object' ||
    input === null ||
    !('briefing' in input) ||
    typeof input.briefing !== 'string'
  )
    return undefined;
  return createHash('sha256').update(input.briefing.trim(), 'utf8').digest('hex');
}

/** The serialized size of an approval's input, or undefined when there is none to carry. */
function inputBytes(input: unknown): number | undefined {
  if (input === undefined) return undefined;
  try {
    const serialized = JSON.stringify(input);
    return serialized === undefined ? undefined : Buffer.byteLength(serialized, 'utf8');
  } catch {
    return undefined;
  }
}

/** Whether a handoff's error result is the denial a device sends from the card. */
function declinedOnCard(output: unknown): boolean {
  try {
    return ((typeof output === 'string' ? output : JSON.stringify(output)) ?? '').includes(
      ASSISTANT_HANDOFF_DECLINED,
    );
  } catch {
    return false;
  }
}

/** The target session a handoff's result names. The output is the tool's JSON answer,
 *  possibly wrapped as MCP text content, so the id is read from its serialized form. */
function handoffTarget(
  output: unknown,
): { sessionId: string; queued: boolean; briefingReceipt?: string } | undefined {
  const text =
    typeof output === 'string'
      ? output
      : Array.isArray(output)
        ? output
            .map((part: unknown) =>
              typeof part === 'object' && part !== null && 'text' in part ? String(part.text) : '',
            )
            .join('')
        : undefined;
  let parsed: unknown = output;
  if (text !== undefined) {
    try {
      parsed = JSON.parse(text);
    } catch {
      return undefined;
    }
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const { sessionId, queued, briefingSha256 } = parsed as {
    sessionId?: unknown;
    queued?: unknown;
    briefingSha256?: unknown;
  };
  return typeof sessionId === 'string' && sessionId.length > 0
    ? {
        sessionId,
        queued: queued === true,
        ...(typeof briefingSha256 === 'string' ? { briefingReceipt: briefingSha256 } : {}),
      }
    : undefined;
}

function toolItem(
  name: string,
  input: unknown,
  id: string,
  at: number,
): ProjectionItem | undefined {
  const record =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  if (isTool(name, ASSISTANT_TOOL) && record.action === 'add_task') {
    return {
      kind: 'task',
      id,
      at,
      title: typeof record.title === 'string' ? record.title : '',
      projectId: typeof record.projectId === 'string' ? record.projectId : '',
      state: 'pending',
    };
  }
  if (
    isTool(name, ASSISTANT_TOOL) &&
    (record.action === 'prepare_meeting' || record.action === 'join_meeting')
  ) {
    return {
      kind: 'meeting',
      id,
      at,
      action: record.action === 'join_meeting' ? 'join' : 'prepare',
      // Only online meetings can be joined; the schema refuses anything else.
      mode:
        record.action === 'prepare_meeting' && record.mode === 'in_person' ? 'in_person' : 'online',
      eventKey: typeof record.eventKey === 'string' ? record.eventKey : null,
      title: typeof record.title === 'string' ? record.title : null,
      state: 'pending',
    };
  }
  if (isTool(name, 'verity_session_handoff')) {
    const target = record.target as Record<string, unknown> | undefined;
    const fresh = target?.newSession as Record<string, unknown> | undefined;
    const request = sessionHandoffRequestSchema.safeParse(input);
    const requestedTarget = request.success ? request.data.target : undefined;
    const requestedSessionId =
      requestedTarget !== undefined && 'sessionId' in requestedTarget
        ? requestedTarget.sessionId
        : undefined;
    const project = target?.project ?? fresh?.project;
    return {
      kind: 'assignment',
      id,
      at,
      title: typeof record.title === 'string' ? record.title : '',
      project: typeof project === 'string' ? project : null,
      ...(requestedSessionId === undefined ? {} : { requestedSessionId }),
      state: 'pending',
    };
  }
  return undefined;
}

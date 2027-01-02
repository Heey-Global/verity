import { LIVE_ALERT_MAX_CHOICES, type AgentEvent } from '@verity/events';
import { secretApprovalCardSchema, secretApprovalNeedsDevice } from '@verity/secret-contracts';
import type { SequencedEvent } from '@verity/store';
import type { PushSessionContext } from './pr-ready-push.js';
import type { PushRouter } from './push-router.js';
import type { PushLogger, PushNotification } from './push-sender.js';
import { openQuestionFromLog, type OpenQuestion } from './open-question.js';

const DEFAULT_PRESENCE_DEBOUNCE_MS = 750;
const TERMINAL_STATE_RETENTION_MS = 5 * 60 * 1_000;
const TERMINAL_ERROR_KINDS = new Set(['spawn_failed', 'run_failed', 'crashed']);
interface SessionFireState {
  readonly openTasks: Set<string>;
  terminalHandled: boolean;
  terminalOutcome: 'completed' | 'crashed' | undefined;
  readonly handledPermissions: Set<string>;
  /** What the shared question rule reads of the current turn. */
  log: SequencedEvent[];
  /** Whether {@link log} begins at the turn's opening prompt. */
  sawOpeningPrompt: boolean;
}

/** The offered answers as notification buttons, when they fit on them. */
function notificationLabels(question: OpenQuestion): string[] | undefined {
  const { choices } = question;
  return choices !== undefined &&
    choices.multiSelect !== true &&
    choices.options.length <= LIVE_ALERT_MAX_CHOICES
    ? choices.options.map((option) => option.label)
    : undefined;
}

/** What `openQuestionFromLog` reads of a running turn, without its payloads. */
function questionEvent(event: AgentEvent): AgentEvent | undefined {
  switch (event.t) {
    case 'prompt':
      return { ...event, text: '' };
    case 'task':
      return event.phase === 'progress' ? undefined : event;
    case 'status':
    case 'result':
    case 'interrupted':
    case 'error':
    case 'choices':
      return event;
    default:
      return undefined;
  }
}

export interface PushFirePoints {
  observe(sessionId: string, event: SequencedEvent): void;
  /** The session's turn lock moved: a question held back for it may be due. */
  sessionChanged(sessionId: string): void;
  permissionResolved(sessionId: string, toolUseId: string): void;
  /** The user the session's current (or last) turn runs for, if known. */
  initiatorOf(sessionId: string): Promise<string | undefined>;
  close(): Promise<void>;
}

export interface PushFirePointOptions {
  getEvents?: ((sessionId: string) => Promise<AgentEvent[]>) | undefined;
  router: Pick<PushRouter, 'notify' | 'cancel'>;
  logger?: PushLogger | undefined;
  debounceMs?: number | undefined;
  describeSession?: ((sessionId: string) => Promise<PushSessionContext>) | undefined;
  /** Whether no turn runs or is queued. Absent, a finished turn counts as rest. */
  sessionRests?: ((sessionId: string) => boolean) | undefined;
  /** The stored end of the session's log, for a turn this process joined late. */
  getTurnLog?: ((sessionId: string) => Promise<readonly SequencedEvent[]>) | undefined;
}

/** Recover ownership without replaying notification fire points after a restart. */
export function persistedTurnInitiator(events: readonly AgentEvent[]): string | undefined {
  const prompt = events.findLast(
    (event) => event.t === 'prompt' && event.steered !== true && event.initiatedBy !== undefined,
  );
  return prompt?.t === 'prompt' ? prompt.initiatedBy?.userId : undefined;
}

function pushHeading(context: PushSessionContext, purpose: string): string {
  return `${context.project?.trim() || 'Verity'} · ${purpose}`;
}

function pushSessionName(context: PushSessionContext): string {
  return context.session?.trim() || 'A session';
}

class DefaultPushFirePoints implements PushFirePoints {
  private readonly debounceMs: number;
  private readonly sessions = new Map<string, SessionFireState>();
  /** Kept apart from the per-turn state, which is evicted after a turn ends: a
   * notification about the session's work after that (a PR becoming ready) still
   * belongs to whoever ran it. */
  private readonly initiators = new Map<string, string>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly active = new Set<Promise<void>>();
  private readonly pendingSends = new Map<string, Set<{ cancelled: boolean }>>();
  /** Turns that ended on a question while the session was not at rest yet. */
  private readonly parked = new Map<string, SessionFireState>();
  private closed = false;

  constructor(private readonly options: PushFirePointOptions) {
    this.debounceMs = options.debounceMs ?? DEFAULT_PRESENCE_DEBOUNCE_MS;
  }

  observe(sessionId: string, sequenced: SequencedEvent): void {
    if (this.closed) return;
    const { event } = sequenced;
    const state = this.state(sessionId);
    if (event.t === 'prompt' && event.steered !== true) {
      state.log = [];
      state.sawOpeningPrompt = true;
    }
    const kept = questionEvent(event);
    if (kept !== undefined) state.log.push({ ...sequenced, event: kept });

    if (event.t === 'session' || event.t === 'prompt') {
      // Steering a running turn does not make it someone else's turn, and a
      // prompt without a user behind it (a linked peer, a server follow-up)
      // continues the work of whoever ran the session last.
      if (event.t === 'prompt' && event.steered !== true && event.initiatedBy !== undefined) {
        this.initiators.set(sessionId, event.initiatedBy.userId);
      }
      state.terminalHandled = false;
      state.terminalOutcome = undefined;
      this.cancelTerminal(sessionId);
      this.cancel(`cleanup:${sessionId}`);
      // An answer (or any new prompt) settles an open question everywhere.
      this.options.router.cancel(`question:${sessionId}`);
      this.cancelPermissions(sessionId, state);
      state.handledPermissions.clear();
      state.openTasks.clear();
      return;
    }
    if (event.t === 'task') {
      if (event.phase === 'started') {
        state.openTasks.add(event.id);
        state.terminalHandled = false;
        state.terminalOutcome = undefined;
      } else if (event.phase === 'ended') {
        state.openTasks.delete(event.id);
      }
      return;
    }
    if (event.t === 'permission') {
      if (state.handledPermissions.has(event.id)) return;
      state.handledPermissions.add(event.id);
      const key = `permission:${sessionId}:${event.id}`;
      this.schedule(key, sessionId, 'permission', async (current) => {
        const context = await this.describeSession(sessionId);
        const initiatorUserId = await this.initiatorOf(sessionId);
        if (!current()) return;
        const title = pushHeading(context, 'Permission needed');
        const body = `${pushSessionName(context)} requests permission to continue.`;
        // Setup choices need the session card's explicit action; generic Allow loses it. A
        // protected secret is approved on the card with Face ID (ADR 0038); an unsigned
        // Allow from the notification would only be refused.
        // A card the contracts cannot read may hide one, as the app also assumes.
        const marked = (event.input as { secretApproval?: unknown } | null)?.secretApproval;
        const card = secretApprovalCardSchema.safeParse(marked);
        const categoryId =
          event.tool === 'verity_package_install' ||
          (marked != null && (!card.success || secretApprovalNeedsDevice(card.data)))
            ? 'SESSION_STATUS'
            : 'PERMISSION_PROMPT';
        return this.options.router.notify({
          key,
          sessionId,
          initiatorUserId,
          notification: {
            title,
            body,
            categoryId,
            data: { sessionId, kind: 'permission', toolUseId: event.id },
            priority: 'high',
            sound: 'default',
          },
          alert: {
            sessionId,
            kind: 'permission',
            categoryId,
            toolUseId: event.id,
            title,
            body,
          },
        });
      });
      return;
    }
    if (event.t === 'status') {
      if (event.state === 'running') {
        state.terminalHandled = false;
        state.terminalOutcome = undefined;
        this.cancelTerminal(sessionId);
      } else if (event.state === 'completed') {
        this.scheduleTerminal(sessionId, 'completed', state);
      } else if (event.state === 'crashed') {
        this.scheduleTerminal(sessionId, 'crashed', state);
      }
      return;
    }
    if (event.t === 'result' && state.openTasks.size === 0) {
      this.scheduleTerminal(sessionId, 'completed', state);
      return;
    }
    if (event.t === 'error' && TERMINAL_ERROR_KINDS.has(event.kind)) {
      this.scheduleTerminal(sessionId, 'crashed', state);
    }
  }

  sessionChanged(sessionId: string): void {
    const state = this.parked.get(sessionId);
    if (this.closed || state === undefined) return;
    if (this.options.sessionRests?.(sessionId) === false) return;
    this.parked.delete(sessionId);
    this.announceTerminal(sessionId, 'completed', state);
  }

  permissionResolved(sessionId: string, toolUseId: string): void {
    const key = `permission:${sessionId}:${toolUseId}`;
    this.cancel(key);
    this.options.router.cancel(key);
    this.state(sessionId).handledPermissions.add(toolUseId);
  }

  async initiatorOf(sessionId: string): Promise<string | undefined> {
    const observed = this.initiators.get(sessionId);
    if (observed !== undefined || this.options.getEvents === undefined) return observed;
    const persisted = persistedTurnInitiator(await this.options.getEvents(sessionId));
    const current = this.initiators.get(sessionId) ?? persisted;
    if (current !== undefined) this.initiators.set(sessionId, current);
    return current;
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.parked.clear();
    await Promise.allSettled([...this.active]);
  }

  private state(sessionId: string): SessionFireState {
    let state = this.sessions.get(sessionId);
    if (state === undefined) {
      state = {
        openTasks: new Set(),
        terminalHandled: false,
        terminalOutcome: undefined,
        handledPermissions: new Set(),
        log: [],
        sawOpeningPrompt: false,
      };
      this.sessions.set(sessionId, state);
    }
    return state;
  }

  private scheduleTerminal(
    sessionId: string,
    outcome: 'completed' | 'crashed',
    state: SessionFireState,
  ): void {
    if (state.terminalHandled) {
      if (outcome !== 'crashed' || state.terminalOutcome === 'crashed') return;
    }
    this.cancelTerminal(sessionId);
    state.terminalHandled = true;
    state.terminalOutcome = outcome;
    this.cancelPermissions(sessionId, state);
    this.scheduleStateCleanup(sessionId, state);
    this.announceTerminal(sessionId, outcome, state);
  }

  /** A turn that finished normally is either an actionable question (the
   * AGENT_QUESTION reply category) or an ordinary completion. Both are a single
   * per-turn terminal notification, so they share the `terminal:` timer key and
   * the `terminalHandled` guard — only one ever fires. */
  private announceTerminal(
    sessionId: string,
    outcome: 'completed' | 'crashed',
    state: SessionFireState,
  ): void {
    this.schedule(`terminal:${sessionId}`, sessionId, outcome, async (current) => {
      const question =
        outcome === 'completed' ? await this.openQuestion(sessionId, state) : undefined;
      const context = await this.describeSession(sessionId);
      const initiatorUserId = await this.initiatorOf(sessionId);
      if (!current()) return;
      if (question !== undefined) {
        const rests = (): boolean => this.options.sessionRests?.(sessionId) ?? true;
        if (!rests()) {
          // The overview shows no question while a turn holds the session or a
          // queued message is about to start one. Wait for the release; if the
          // next turn starts instead, its prompt drops this.
          this.parked.set(sessionId, state);
          return;
        }
        const choices = notificationLabels(question);
        const title = pushHeading(context, 'Reply needed');
        const body = `${pushSessionName(context)} is waiting for your answer.`;
        return this.options.router.notify({
          key: `question:${sessionId}`,
          sessionId,
          initiatorUserId,
          stillOpen: rests,
          notification: {
            title,
            body,
            categoryId: 'AGENT_QUESTION',
            // The number lets the app recognise a notification whose question is
            // settled; it says nothing about the content.
            data: { sessionId, kind: 'question', questionSeq: question.seq },
            priority: 'high',
            sound: 'default',
          },
          // The labels travel only on the authenticated live socket; the push
          // payload stays free of agent text (ADR 0008).
          alert: {
            sessionId,
            kind: 'question',
            categoryId: 'AGENT_QUESTION',
            questionSeq: question.seq,
            ...(choices !== undefined ? { choices } : {}),
            title,
            body,
          },
        });
      }
      const notification: PushNotification = {
        title: pushHeading(context, outcome === 'completed' ? 'Turn complete' : 'Session stopped'),
        body:
          outcome === 'completed'
            ? `${pushSessionName(context)} finished its turn.`
            : `${pushSessionName(context)} stopped unexpectedly.`,
        categoryId: 'SESSION_STATUS',
        data: { sessionId, kind: outcome },
        priority: outcome === 'completed' ? 'normal' : 'high',
      };
      return this.options.router.notify({
        key: `terminal:${sessionId}`,
        sessionId,
        initiatorUserId,
        notification,
      });
    });
  }

  /** What the finished turn asks, by the rule the overview applies. */
  private async openQuestion(
    sessionId: string,
    state: SessionFireState,
  ): Promise<OpenQuestion | undefined> {
    // A turn that began before this process started was only partly observed.
    if (!state.sawOpeningPrompt && this.options.getTurnLog !== undefined) {
      const stored = await this.options.getTurnLog(sessionId).catch(() => undefined);
      if (stored !== undefined) return openQuestionFromLog(stored);
    }
    return openQuestionFromLog(state.log);
  }

  /** Drop the turn's terminal notification, whether scheduled, sending or parked. */
  private cancelTerminal(sessionId: string): void {
    this.parked.delete(sessionId);
    this.cancel(`terminal:${sessionId}`);
  }

  private async describeSession(sessionId: string): Promise<PushSessionContext> {
    return (await this.options.describeSession?.(sessionId).catch(() => ({}))) ?? {};
  }

  private schedule(
    key: string,
    sessionId: string,
    kind: 'permission' | 'completed' | 'crashed',
    send: (current: () => boolean) => Promise<unknown>,
  ): void {
    if (this.timers.has(key)) return;
    const timer = setTimeout(() => {
      this.timers.delete(key);
      // Whether anyone is looking is decided per user by the router.
      if (this.closed) return;
      const delivery = { cancelled: false };
      const pending = this.pendingSends.get(key) ?? new Set<{ cancelled: boolean }>();
      pending.add(delivery);
      this.pendingSends.set(key, pending);
      const task = send(() => !this.closed && !delivery.cancelled)
        .then(() => undefined)
        .catch(() => {
          this.options.logger?.warn({ component: 'push', kind }, 'verity: push fire point failed');
        })
        .finally(() => {
          this.active.delete(task);
          pending.delete(delivery);
          if (pending.size === 0 && this.pendingSends.get(key) === pending)
            this.pendingSends.delete(key);
        });
      this.active.add(task);
    }, this.debounceMs);
    timer.unref?.();
    this.timers.set(key, timer);
  }

  private cancel(key: string): void {
    for (const delivery of this.pendingSends.get(key) ?? []) delivery.cancelled = true;
    this.pendingSends.delete(key);
    const timer = this.timers.get(key);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(key);
  }

  private cancelPermissions(sessionId: string, state: SessionFireState): void {
    for (const toolUseId of state.handledPermissions) {
      this.cancel(`permission:${sessionId}:${toolUseId}`);
      this.options.router.cancel(`permission:${sessionId}:${toolUseId}`);
    }
  }

  /** Keep terminal state briefly to collapse late result/status duplicates, then
   * evict it so a long-lived server does not retain every session it has seen. */
  private scheduleStateCleanup(sessionId: string, state: SessionFireState): void {
    const key = `cleanup:${sessionId}`;
    this.cancel(key);
    const timer = setTimeout(() => {
      this.timers.delete(key);
      if (this.sessions.get(sessionId) === state && state.terminalHandled) {
        this.sessions.delete(sessionId);
      }
    }, this.debounceMs + TERMINAL_STATE_RETENTION_MS);
    timer.unref?.();
    this.timers.set(key, timer);
  }
}

export function createPushFirePoints(options: PushFirePointOptions): PushFirePoints {
  return new DefaultPushFirePoints(options);
}

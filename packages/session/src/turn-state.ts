// What changes between two turns of one conversation: marks, tasks, planning,
// decisions, secret names. Every agent receives it the same way, with the user's
// message and only when it changed. It must not go into `appendSystemPrompt`: an agent
// with a system-prompt channel (Claude) records the first one and ignores later ones
// until it compacts, so the state would silently stick at its first value; one without
// (Codex, OpenCode) would collect a full copy in its history with every message.
import { planningDirective } from './conductor-run-options.js';
import {
  assignedTasksPrompt,
  mockupReviewSection,
  projectDecisionsPrompt,
} from './conductor-context-prompts.js';
import type { Backend } from './backend.js';
import type { RunTurnOptions } from './backend-contract.js';
import type { ConductorDeps } from './conductor-deps.js';
import {
  carriesBrokeredSecretTools,
  formatBrokeredSecretAliases,
  resumePolicy,
  type TurnCodeHost,
} from './turn-system-prompt.js';
import type { SessionRecord } from '@verity/store';

/**
 * Whether the agent takes Verity's policy through a system prompt of its own. It then
 * keeps the one from the conversation's first request and reads it again only after a
 * compaction. The others read their directives in front of every message
 * (`promptWithSystemDirectives`). Exhaustive, so a new backend has to answer.
 */
export function hasSystemPromptChannel(backend: Backend): boolean {
  switch (backend.runnerSupervisorBackend) {
    case 'claude-acp':
      return true;
    case 'codex-acp':
    case 'opencode-acp':
    case undefined:
      return false;
  }
}

const SECTION_TITLES = {
  planning: 'Active or dismissed planning mode',
  workspace: 'Code host and workspace rules',
  decisions: 'Project decision directory',
  tasks: 'Assigned tasks',
  mockups: 'Mockup review',
  secrets: 'Secret names',
} as const;
type SectionKey = keyof typeof SECTION_TITLES;
type Sections = ReadonlyMap<SectionKey, string>;

interface Delivered {
  sections: Sections;
  /** Newest event before the turn: a compaction after it drops what was said. */
  seq: number;
  /** Set once the turn that carried the sections succeeded. */
  backendSessionId?: string;
}

interface TurnStateInput {
  session: SessionRecord | undefined;
  backend: Backend;
  codeHost: TurnCodeHost;
  planning: boolean;
  compact: boolean;
  /** Whose account the turn runs on: it decides which secret names exist. */
  initiatedBy: { readonly userId: string } | undefined;
}

type StatefulRunOptions = Pick<
  RunTurnOptions,
  'prompt' | 'appendSystemPrompt' | 'resumeSessionId' | 'toolless' | 'gatewayToolsOnly'
>;

/** Built-in commands that start no work and would read added text as their argument.
 *  Anything else with a leading slash (`/review`, a path) runs a turn and needs the state. */
const HOUSEKEEPING_COMMAND = /^\s*\/(?:compact|clear|context|cost|usage)(?:\s|$)/u;

/** Replaces values, never rules: the planning workflow and the workspace rules stand in
 *  the system directives, and a topic that is merely "not listed" must not revoke them. */
const FULL_HEADER =
  '# Current Verity state\nAdded by Verity, not written by the user. These are the complete current values for: an active or dismissed planning mode, the project decision directory, assigned tasks, a mockup review and secret names. Earlier values for these, also ones recorded when the conversation began, are outdated; a value not listed here no longer applies. Standing instructions, including how to plan and the workspace rules, stay in force.';
const CHANGE_HEADER =
  '# Current Verity state: changes\nAdded by Verity, not written by the user. These sections replace their earlier versions; all others still apply as last stated.';

export class TurnStateDelivery {
  private readonly delivered = new Map<string, Delivered>();

  constructor(
    private readonly deps: Pick<
      ConductorDeps,
      'store' | 'assignedTasksPrompt' | 'projectDecisionDirectory' | 'brokeredSecretAliases'
    >,
  ) {}

  /** Add what changed since the conversation last heard from Verity to the message. */
  async apply(runOpts: StatefulRunOptions, input: TurnStateInput): Promise<void> {
    const { session, backend } = input;
    const secretAliases = await this.secretAliases(input);
    const decisions = session ? await projectDecisionsPrompt(session, this.deps) : '';
    const tasks = session ? await assignedTasksPrompt(session, this.deps) : '';
    const mockups = session ? mockupReviewSection(session) : '';
    const ownChannel = hasSystemPromptChannel(backend);
    const texts: Record<SectionKey, string> = {
      planning: session ? planningDirective(session, input.planning, input.compact) : '',
      // Without that channel the rules precede every message anyway. Roles limited to
      // Verity's tools neither commit nor push.
      workspace:
        !ownChannel || runOpts.toolless || runOpts.gatewayToolsOnly
          ? ''
          : resumePolicy(input.codeHost),
      decisions,
      tasks,
      mockups,
      // A failed lookup must not read as the secrets being gone.
      secrets:
        secretAliases === 'unavailable'
          ? 'Secret names could not be looked up for this turn. Names listed earlier may still be valid.'
          : formatBrokeredSecretAliases(secretAliases),
    };
    const sections = new Map(
      (Object.keys(SECTION_TITLES) as SectionKey[])
        .map((key) => [key, texts[key].trim()] as const)
        .filter(([, text]) => text !== ''),
    );
    const sessionId = session?.sessionId;
    if (ownChannel && HOUSEKEEPING_COMMAND.test(runOpts.prompt ?? '')) {
      // The command carries no state, so its success must not confirm an entry this
      // conversation never received.
      if (sessionId !== undefined && !this.holds(sessionId, runOpts.resumeSessionId))
        this.forget(sessionId);
      return;
    }
    const known =
      sessionId === undefined ? undefined : await this.known(sessionId, runOpts.resumeSessionId);
    const nothingToSay = sections.size === 0 && runOpts.resumeSessionId === undefined;
    const text = known
      ? changes(known, sections)
      : nothingToSay
        ? []
        : [FULL_HEADER, ...sections.values()];
    if (text.length > 0)
      runOpts.prompt = [(runOpts.prompt ?? '').trimEnd(), ...text].filter(Boolean).join('\n\n');
    if (sessionId !== undefined)
      this.delivered.set(sessionId, {
        sections,
        seq: await this.deps.store.latestEventSeq(sessionId),
      });
  }

  /** The turn succeeded, so the conversation holds what {@link apply} added. Without
   *  this call the next turn states everything again. */
  confirm(sessionId: string, backendSessionId: string | undefined): void {
    const entry = this.delivered.get(sessionId);
    if (entry && backendSessionId !== undefined) entry.backendSessionId = backendSessionId;
  }

  /** The conversation heard newer state another way, or is gone. */
  forget(sessionId: string): void {
    this.delivered.delete(sessionId);
  }

  /** The mockup marks for a message folded into the running turn. */
  steeringSection(session: SessionRecord | undefined): string {
    const section = session ? mockupReviewSection(session) : '';
    // The marks may return to what the turn began with, which would read as unchanged.
    if (session && section) this.forget(session.sessionId);
    return section;
  }

  /**
   * The names of the project's brokered secrets, or `undefined` when the session has
   * no project or the deployment wires no resolver. A failed lookup is `'unavailable'`,
   * so that it does not read as the secrets being gone.
   *
   * Gated on whether the backend can reach the tools at all, NOT on which of the two
   * channels carries them. The names answer "which `secretAlias` may I pass", and every
   * ACP turn reaching the tools through the loopback MCP gateway has to answer it.
   * Omitting them leaves ACP sessions guessing names, and a guess is indistinguishable from the
   * secret not existing, which pushes an agent toward reading Doppler itself.
   *
   * Skipping the lookup for a backend that carries no brokered tools also spares it a
   * provider round trip whose answer nothing would read.
   *
   * Fail-soft on purpose: the alias list is an aid, not an authorization step. The
   * broker re-checks every alias at call time, so a missing list costs discoverability
   * and nothing else, and a provider outage must not fail the turn.
   */
  private async secretAliases({
    session,
    backend,
    initiatedBy,
  }: TurnStateInput): Promise<readonly string[] | 'unavailable' | undefined> {
    const projectId = session?.projectId;
    if (!carriesBrokeredSecretTools(backend)) return undefined;
    if (projectId == null || this.deps.brokeredSecretAliases === undefined) return undefined;
    try {
      return await this.deps.brokeredSecretAliases(projectId, initiatedBy);
    } catch {
      return 'unavailable';
    }
  }

  /** Whether a turn of this very conversation delivered the recorded entry. */
  private holds(sessionId: string, resumeSessionId: string | undefined): boolean {
    const delivered = this.delivered.get(sessionId)?.backendSessionId;
    return delivered !== undefined && delivered === resumeSessionId;
  }

  /** What the resumed conversation still holds, if that is certain. */
  private async known(
    sessionId: string,
    resumeSessionId: string | undefined,
  ): Promise<Sections | undefined> {
    const entry = this.delivered.get(sessionId);
    if (!entry || !this.holds(sessionId, resumeSessionId)) return undefined;
    return (await this.deps.store.contextCompactions.happenedAfter(sessionId, entry.seq))
      ? undefined
      : entry.sections;
  }
}

function changes(before: Sections, now: Sections): string[] {
  const changed = [...now].filter(([key, text]) => before.get(key) !== text);
  const ended = [...before.keys()].filter((key) => !now.has(key));
  if (changed.length === 0 && ended.length === 0) return [];
  return [
    CHANGE_HEADER,
    ...changed.map(([, text]) => text),
    ...ended.map((key) => `${SECTION_TITLES[key]}: no longer applies.`),
  ];
}

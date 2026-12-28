import { isDevcontainerRootUserWarning, PROJECT_IMAGE_REBUILDING_WARNING } from '@verity/events';

import type { ProjectLifecycleState, ProjectRecord, SessionSummary } from '../api.js';
import { projectBadge, REBUILDING_PROJECT_BADGE } from './projectBadge.js';
import { sandboxUpdateNeedsAttention } from './sandboxUpdate.js';
import { updateTimeLeft } from './updatePresentation.js';
import { sessionAgentMark, type SessionAgentMark } from './sessionTile.js';
import { sessionWorkActive } from './sessionWork.js';

/**
 * A project card's status, in the session rows' vocabulary: the tile's colour
 * is the project itself, the corner is its agents ({@link projectAgentMark}),
 * and every word lives in the subtitle.
 *
 * An image rebuild has its own progress state. Automatic sandbox updates
 * leave the tile alone unless they need attention.
 */
export type ProjectCardStateKind = 'running' | 'paused' | 'rebuilding' | 'error';

export interface ProjectCardNote {
  label: string;
  /** `attention` when the person has something to do or check. */
  tone: 'muted' | 'attention';
  /** The project is on its way between states (starting, waking, pausing), so a
   *  surface with room for it can show the word with a spinner. */
  transient?: true;
}

export interface ProjectCardState {
  state: ProjectCardStateKind;
  /** A short phrase for the end of the subtitle; the full text stays on the project page. */
  note?: ProjectCardNote;
  /** A warning shown alongside rebuild progress on the card. */
  warning?: string;
}

type CardProject = Pick<
  ProjectRecord,
  'state' | 'lifecycleState' | 'provisionError' | 'provisionWarning'
> & {
  setupStatus?: ProjectRecord['setupStatus'];
  sandboxUpdate?: ProjectRecord['sandboxUpdate'];
  toolkitDrift?: ProjectRecord['toolkitDrift'];
};

// Exhaustive over the lifecycle union: a new server state stops this compiling
// until someone maps it to a card state.
const LIFECYCLE: Record<ProjectLifecycleState, ProjectCardState> = {
  active: { state: 'running' },
  cloning: { state: 'paused', note: { label: 'Preparing…', tone: 'muted', transient: true } },
  container_starting: {
    state: 'paused',
    note: { label: 'Starting…', tone: 'muted', transient: true },
  },
  waking: { state: 'paused', note: { label: 'Waking…', tone: 'muted', transient: true } },
  sleeping_starting: {
    state: 'paused',
    note: { label: 'Pausing…', tone: 'muted', transient: true },
  },
  sleeping: { state: 'paused', note: { label: 'asleep', tone: 'muted' } },
  absent: { state: 'paused' },
  // The only state the reconciler gives a project whose container stopped or
  // vanished; its reason is added below.
  failed: { state: 'error', note: { label: 'Needs repair', tone: 'attention' } },
};

/**
 * The first clause of a provisioning error. The reconciler writes sentences
 * like "Sandbox container stopped — Repair to restart it." and build failures
 * like "Sandbox image build failed: <log line>"; the card has room for the part
 * before the dash or colon, and the project page shows the rest.
 */
export function shortProvisionReason(error: string | null | undefined): string | undefined {
  const first = error
    ?.split(/ — | – |: |\. |\n/, 1)[0]
    ?.trim()
    .replace(/\.$/, '');
  return first ? first : undefined;
}

/** The project's own state on its card. */
export function projectCardState(project: CardProject): ProjectCardState {
  const lifecycle = project.lifecycleState ?? project.state;
  if (lifecycle === 'absent' && project.setupStatus === 'pending')
    return { state: 'paused', note: { label: 'Preparing…', tone: 'muted', transient: true } };
  const base = LIFECYCLE[lifecycle];
  const phase = project.sandboxUpdate?.lifecycle?.phase;
  if (phase === 'switching' || phase === 'queued' || phase === 'building')
    return {
      state: 'rebuilding',
      note: {
        label: [projectBadge(project).label, updateTimeLeft(project.sandboxUpdate!.lifecycle!)]
          .filter(Boolean)
          .join(' · '),
        tone: 'muted',
        transient: true,
      },
    };
  if (phase === 'failed')
    return { state: 'error', note: { label: 'Update failed', tone: 'attention' } };
  if (base.state === 'error') {
    const reason = shortProvisionReason(project.provisionError);
    return {
      state: 'error',
      note: { label: reason ? `Needs repair · ${reason}` : 'Needs repair', tone: 'attention' },
    };
  }
  if (projectBadge(project) === REBUILDING_PROJECT_BADGE) {
    const warning = base.state === 'running' ? runningWarning(project) : undefined;
    return {
      state: 'rebuilding',
      note: { label: 'Rebuilding…', tone: 'muted', transient: true },
      ...(warning ? { warning } : {}),
    };
  }
  if (base.state !== 'running') return base;
  const warning = runningWarning(project);
  return warning ? { state: 'running', note: { label: warning, tone: 'attention' } } : base;
}

/** A short name for what should be checked on a project that runs. */
function runningWarning(project: CardProject): string | undefined {
  const update = project.sandboxUpdate;
  if (update?.recovery?.state === 'failed') return 'Recovery failed';
  if (sandboxUpdateNeedsAttention(update))
    return update.turnBlocked ? 'Update waiting' : 'Update stuck';
  const warning = project.provisionWarning;
  if (warning && warning !== PROJECT_IMAGE_REBUILDING_WARNING)
    return isDevcontainerRootUserWarning(warning) ? 'Runs as root' : 'Check workspace';
  if (hasActionableToolkitDrift(project)) return 'Toolkit check';
  return undefined;
}

/**
 * Whether a drift verdict is worth putting in front of someone on the overview.
 *
 * Only a `drifted` verdict on a `devcontainer` image qualifies, and both halves
 * are load-bearing.
 *
 * `unknown` is excluded because it has no remedy to offer: it covers images that
 * are never attested by design as well as ones that failed the comparison, and
 * the client cannot tell those apart (see the note on the unknown line in
 * `packages/server/src/toolkit-drift.ts`). A chip that cannot terminate is a
 * chip people learn to ignore.
 *
 * `base-image` is excluded for the opposite reason: the verdict is real, but no
 * action available in Verity changes what that image contains — only a rebuilt
 * base image does. It stays visible in the project's own runtime panel, where
 * there is room to say so, rather than in a row-level chip that would read as a
 * to-do.
 *
 * A fleet-wide drift is the normal state right after a Server deploy, so this
 * deliberately narrows to the population a re-provision actually repairs.
 */
export function hasActionableToolkitDrift(project: Pick<ProjectRecord, 'toolkitDrift'>): boolean {
  const drift = project.toolkitDrift;
  return drift?.verdict === 'drifted' && drift.carrier === 'devcontainer';
}

/**
 * The agents' mark on a project's tile: the most urgent mark any of its sessions
 * would carry on its own row. It is computed by {@link sessionAgentMark} itself
 * over the project's sessions folded together, so a project and a session can
 * never rank waiting, working and new differently.
 *
 * `waiting` is whether something in the project waits for the person (a
 * question, an approval, a review): that is what the subtitle's "waiting for
 * you" counts, and the corner's "?" must not disagree with it.
 */
export function projectAgentMark(input: {
  sessions: readonly SessionSummary[];
  unread: ReadonlySet<string>;
  waiting: boolean;
}): SessionAgentMark | undefined {
  const { sessions, unread } = input;
  const awaiting = input.waiting || sessions.some(({ status }) => status === 'awaiting_input');
  const working = sessions.some(sessionWorkActive);
  return sessionAgentMark({
    status: awaiting ? 'awaiting_input' : 'idle',
    working,
    // A working session's unread mark gives way to its working one, as on its row.
    unread: sessions.some(
      (session) => !sessionWorkActive(session) && unread.has(session.sessionId),
    ),
  });
}

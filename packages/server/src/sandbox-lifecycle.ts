import { createHash, randomUUID } from 'node:crypto';
import type { SandboxUpdateStatus } from './sandbox-updates.js';
import type { SandboxUpdateProgress } from './sandbox-update-progress.js';
import type { SandboxUpdateState } from './sandbox-update-policy.js';
import type { PendingSandboxUpdateRecord } from '@verity/store';
import { ACTIVITY_CHECK_DEADLINE_MS } from './pending-sandbox-updates.js';
import {
  activityReasons,
  type ProjectActivityObservation,
  type ProjectActivitySnapshot,
} from './project-idle-sleep.js';
import { observesDevServer, type UpdateActivity } from './sandbox-update-activity.js';
import { canInterruptSandboxServices } from './sandbox-update-policy.js';

export interface UpdateLifecycle {
  phase:
    | 'scheduled'
    | 'waiting'
    | 'queued'
    | 'building'
    | 'switching'
    | 'updated'
    | 'failed'
    | 'current'
    | 'unknown';
  revision: number;
  attemptId: string;
  phaseSince: number;
  targetVersion: string | null;
  /** When it starts by itself. A waiting update keeps its nightly window. */
  schedule?: 'tonight' | 'idle';
  blockers: string[];
  /** A waiting or failed request for a rebuild, so a retry asks for the same. */
  request?: 'rebuild';
  /** Set while the only thing in the way is activity that cannot be verified. */
  check?: { state: 'checking' | 'timed_out'; since: number; attempt?: number };
  names?: string[];
  /** What runs, for the administrators' project page only. */
  activity?: UpdateActivity[];
  confirmation?: string;
  queue?: { position: number; total: number };
  build?: { step: string; estimatedRemainingSeconds?: number };
  attention: { required: boolean; since?: number };
  reasonCode?:
    'overtaken' | 'storage' | 'build' | 'recovery' | 'unavailable' | 'stalled' | 'internal';
  primaryAction?: 'update' | 'stop' | 'retry' | 'storage' | 'diagnostics' | 'services';
}
export function activityToken(snapshot: ProjectActivitySnapshot, names: string[]) {
  // A late liveness check is the same server, not other activity: `names` lists
  // it either way, so an agreement survives the check.
  const observations: ProjectActivityObservation[] = snapshot.observations.filter(
    (o) => o.reason !== 'dev_server' && o.source !== 'dev_server_unverified',
  );
  if (observesDevServer(snapshot))
    observations.push({ reason: 'dev_server', source: 'dev_server' });
  return createHash('sha256')
    .update(
      JSON.stringify([
        observations
          .map((o) => [o.reason, o.source, o.sessionId, o.turnIdentity, o.shareId].join('/'))
          .sort(),
        [...names].sort(),
      ]),
    )
    .digest('hex');
}
/** Why a waiting rebuild ended without being started. */
export const REBUILD_OVERTAKEN =
  'Another sandbox update or new project activity came first; the rebuild was not started.';
function failureCode(message: string) {
  if (message === REBUILD_OVERTAKEN) return 'overtaken';
  if (
    /insufficient.*(space|storage)|storage admission|not enough.*(disk|space)|no space left|GiB.*(free|need)/i.test(
      message,
    )
  )
    return 'storage';
  if (
    /upstream unavailable|temporarily unavailable|service_unreachable|socket_missing/i.test(message)
  )
    return 'unavailable';
  if (/lock.*(timeout|timed out)|stalled/i.test(message)) return 'stalled';
  if (/build|image preparation/i.test(message)) return 'build';
  return 'internal';
}
// REST and the project topic share revisions. No user-specific names enter this cache.
const snapshots = new WeakMap<object, Map<string, { key: string; value: UpdateLifecycle }>>();
export function lifecycleFor(
  owner: object,
  id: string,
  status: SandboxUpdateStatus,
  live: SandboxUpdateProgress | undefined,
  saved: SandboxUpdateState | undefined,
  now = Date.now(),
  pending?: Readonly<PendingSandboxUpdateRecord>,
): UpdateLifecycle {
  let map = snapshots.get(owner);
  if (!map) {
    map = new Map();
    snapshots.set(owner, map);
  }
  const old = map.get(id);
  const recovery = status.recovery;
  const failedRecovery = recovery?.state === 'failed';
  const settled: UpdateLifecycle['phase'] = failedRecovery
    ? 'failed'
    : status.state === 'current'
      ? recovery?.state === 'ready' && now - recovery.at < 300000
        ? 'updated'
        : 'current'
      : status.turnBlocked
        ? 'waiting'
        : status.selfRepair === 'stalled'
          ? 'failed'
          : status.state === 'available'
            ? 'scheduled'
            : 'unknown';
  const phase: UpdateLifecycle['phase'] =
    live?.phase === 'applying'
      ? 'switching'
      : (live?.phase ?? (pending?.state === 'failed' ? 'failed' : pending ? 'waiting' : settled));
  const waiting = phase === 'waiting';
  const blockers = !waiting ? [] : pending ? ['unknown'] : status.blockedBy;
  const since = pending?.since ?? saved?.since;
  const check: UpdateLifecycle['check'] =
    waiting && since !== undefined && blockers.length > 0 && blockers.every((b) => b === 'unknown')
      ? {
          state:
            pending?.state === 'timed_out' ||
            (!pending &&
              saved?.unknownSince !== undefined &&
              now - saved.unknownSince >= ACTIVITY_CHECK_DEADLINE_MS)
              ? 'timed_out'
              : 'checking',
          since: pending?.since ?? saved?.unknownSince ?? since,
          ...(pending ? { attempt: pending.attempts + 1 } : {}),
        }
      : undefined;
  const tonight = !pending && status.scheduledTonight === true;
  const required =
    phase === 'failed' ||
    (waiting &&
      // Tonight's window restarts dev servers by itself, so nobody has to act.
      (!tonight || !!status.overdue) &&
      (!!status.overdue ||
        (since === undefined ? status.turnBlocked : now - (check?.since ?? since) >= 3600000)) &&
      (check?.state === 'timed_out' ||
        blockers.some((b) => ['turn', 'dev_server', 'preview'].includes(b))));
  // Without the project's name, which may itself read like a cause.
  const failureMessage = (pending?.error ?? status.lastRepairFailure?.message ?? '').replace(
    /^Recreating the sandbox of .*? failed: /u,
    '',
  );
  const reason =
    phase === 'failed'
      ? failedRecovery && !pending
        ? 'recovery'
        : failureCode(failureMessage)
      : undefined;
  const action =
    reason === 'storage'
      ? 'storage'
      : reason === 'recovery'
        ? 'services'
        : reason === 'stalled'
          ? 'diagnostics'
          : reason || check?.state === 'timed_out'
            ? 'retry'
            : waiting && blockers.some((b) => b !== 'unknown')
              ? 'stop'
              : phase === 'scheduled'
                ? 'update'
                : undefined;
  const targetVersion = status.targetVersion ?? status.currentVersion;
  const schedule = tonight ? 'tonight' : phase === 'scheduled' ? 'idle' : undefined;
  const key = JSON.stringify([
    phase,
    live,
    status.target,
    status.targetRevision,
    targetVersion,
    blockers,
    since,
    required,
    reason,
    schedule,
    check,
    pending?.state,
    status.wakeFailure,
    recovery?.at,
    status.lastRepairFailure?.at,
  ]);
  if (old?.key === key) return old.value;
  const previous = old?.value;
  const phaseSince =
    live?.since ??
    (waiting ? since : undefined) ??
    (previous?.phase === phase ? previous.phaseSince : now);
  const value: UpdateLifecycle = {
    phase,
    phaseSince,
    revision: Math.max(now, saved?.attempt?.revision ?? 0, (previous?.revision ?? 0) + 1),
    attemptId:
      live?.attemptId ??
      pending?.attemptId ??
      (recovery ? saved?.attempt?.id : undefined) ??
      (previous?.targetVersion === targetVersion && previous.phase === phase
        ? previous.attemptId
        : randomUUID()),
    targetVersion,
    blockers,
    attention: { required, ...(required ? { since: phaseSince } : {}) },
    ...((phase === 'scheduled' || waiting) && schedule ? { schedule } : {}),
    ...(check ? { check } : {}),
    ...(!live && pending?.forceRebuild ? { request: 'rebuild' as const } : {}),
    ...(reason ? { reasonCode: reason } : {}),
    ...(action ? { primaryAction: action } : {}),
    ...(live?.queue ? { queue: live.queue } : {}),
    ...(live?.phase === 'building'
      ? {
          build: {
            step: 'Building the sandbox image',
            ...(live.eta === undefined ? {} : { estimatedRemainingSeconds: live.eta }),
          },
        }
      : {}),
  };
  if (map.size >= 10000 && !old) map.delete(map.keys().next().value!);
  map.set(id, { key, value });
  return value;
}

/**
 * The lifecycle as one person's project page shows it: what runs right now wins
 * over what the last reconciler pass saw, so a dev server started a moment ago
 * is named before anyone chooses "Update now".
 */
export function observedLifecycle(
  flow: UpdateLifecycle,
  snapshot: ProjectActivitySnapshot,
  services: string[],
  activity: UpdateActivity[] | undefined,
): UpdateLifecycle {
  const reasons = activityReasons(snapshot);
  const blockers = [...new Set([...flow.blockers, ...reasons])];
  const viewed: UpdateLifecycle = {
    ...flow,
    confirmation: activityToken(snapshot, services),
    blockers,
    names: activity
      ? [...new Set(activity.map((entry) => entry.name))]
      : snapshot.observations.length
        ? ['other project activity']
        : [],
    ...(activity ? { activity } : {}),
  };
  // A request that waits for its own checks keeps saying so until it settles.
  if (flow.check?.attempt !== undefined) return viewed;
  if (flow.phase !== 'scheduled' && flow.phase !== 'waiting') return viewed;
  const known = reasons.filter((reason) => reason !== 'unknown');
  const rest = { ...viewed };
  delete rest.schedule;
  delete rest.check;
  delete rest.primaryAction;
  if (known.length > 0)
    return {
      ...rest,
      phase: 'waiting',
      blockers: reasons,
      primaryAction: 'stop',
      ...(canInterruptSandboxServices(reasons) ? { schedule: 'tonight' as const } : {}),
    };
  if (reasons.length > 0) return { ...viewed, blockers: flow.blockers };
  // Nothing runs any more; the next pass starts the update.
  return {
    ...rest,
    phase: 'scheduled',
    blockers: [],
    schedule: 'idle',
    attention: { required: false },
    primaryAction: 'update',
  };
}

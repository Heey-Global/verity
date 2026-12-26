import { createHash, randomUUID } from 'node:crypto';
import type { SandboxUpdateStatus } from './sandbox-updates.js';
import type { SandboxUpdateProgress } from './sandbox-update-progress.js';
import type { SandboxUpdateState } from './sandbox-update-policy.js';
import type { ProjectActivitySnapshot } from './project-idle-sleep.js';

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
  schedule?: 'tonight' | 'idle';
  blockers: string[];
  names?: string[];
  confirmation?: string;
  queue?: { position: number; total: number };
  build?: { step: string; estimatedRemainingSeconds?: number };
  attention: { required: boolean; since?: number };
  reasonCode?: 'storage' | 'build' | 'recovery' | 'unavailable' | 'stalled' | 'internal';
  primaryAction?: 'update' | 'stop' | 'retry' | 'storage' | 'diagnostics' | 'services';
}
export function activityToken(snapshot: ProjectActivitySnapshot, names: string[]) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        snapshot.observations
          .map((o) => [o.reason, o.source, o.sessionId, o.turnIdentity, o.shareId].join('/'))
          .sort(),
        [...names].sort(),
      ]),
    )
    .digest('hex');
}
function failureCode(message: string) {
  if (
    /insufficient.*(space|storage)|storage admission|not enough.*(disk|space)|no space left|GiB.*(free|need)/i.test(
      message,
    )
  )
    return 'storage';
  if (/upstream unavailable|temporarily unavailable/i.test(message)) return 'unavailable';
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
): UpdateLifecycle {
  let map = snapshots.get(owner);
  if (!map) {
    map = new Map();
    snapshots.set(owner, map);
  }
  const old = map.get(id);
  const recovery = status.recovery;
  const failedRecovery = recovery?.state === 'failed';
  const phase: UpdateLifecycle['phase'] =
    live?.phase === 'applying'
      ? 'switching'
      : (live?.phase ??
        (failedRecovery
          ? 'failed'
          : status.state === 'current'
            ? recovery?.state === 'ready' && now - recovery.at < 300000
              ? 'updated'
              : 'current'
            : status.turnBlocked
              ? status.scheduledTonight && !status.overdue
                ? 'scheduled'
                : 'waiting'
              : status.selfRepair === 'stalled'
                ? 'failed'
                : status.state === 'available'
                  ? 'scheduled'
                  : 'unknown'));
  const waiting = phase === 'waiting';
  const blockers = waiting || phase === 'scheduled' ? status.blockedBy : [];
  const since = saved?.since;
  const required =
    phase === 'failed' ||
    (waiting &&
      (!!status.overdue || (since === undefined ? status.turnBlocked : now - since >= 3600000)) &&
      blockers.some((b) => ['turn', 'dev_server', 'preview'].includes(b)));
  const reason =
    phase === 'failed'
      ? failedRecovery
        ? 'recovery'
        : failureCode(status.lastRepairFailure?.message ?? '')
      : undefined;
  const action =
    reason === 'storage'
      ? 'storage'
      : reason === 'recovery'
        ? 'services'
        : reason === 'stalled'
          ? 'diagnostics'
          : reason
            ? 'retry'
            : waiting && blockers.some((b) => b !== 'unknown')
              ? 'stop'
              : phase === 'scheduled'
                ? 'update'
                : undefined;
  const targetVersion = status.targetVersion ?? status.currentVersion;
  const schedule = status.scheduledTonight ? 'tonight' : 'idle';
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
      (recovery ? saved?.attempt?.id : undefined) ??
      (previous?.targetVersion === targetVersion && previous.phase === phase
        ? previous.attemptId
        : randomUUID()),
    targetVersion,
    blockers,
    attention: { required, ...(required ? { since: phaseSince } : {}) },
    ...(phase === 'scheduled' ? { schedule } : {}),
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

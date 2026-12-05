import { z } from 'zod';

import type { ServerUpdateOperation, TransportRequestInit } from './api.js';

// The control-plane database on the Updates screen (ADR 0008 D14): `GET /server/postgres`
// and the guided major upgrade, plus the update channel, which shares the screen.
// `VerityClient` carries these calls (docs/adr/0029-module-boundaries-and-file-size.md).

const major = z.number().int().min(10).max(999);
const UPGRADE_PHASES = [
  'requested',
  'staging',
  'staged',
  'switching',
  'switched',
  'releasing',
  'released',
  'reverting',
  'reverted',
] as const;

export const postgresUpgradeSchema = z.object({
  updateId: z.string(),
  fromMajor: major,
  toMajor: major,
  phase: z.enum(UPGRADE_PHASES),
  failure: z.string().nullable(),
  updatedAt: z.string(),
});
export type PostgresUpgrade = z.infer<typeof postgresUpgradeSchema>;

export const serverDatabaseSchema = z.object({
  running: z.object({ major, version: z.string().nullable() }).nullable(),
  maintainedVersion: z.string().nullable(),
  upToDate: z.boolean().nullable(),
  support: z.enum(['supported', 'ending', 'unsupported']).nullable(),
  offer: z.object({ toMajor: major }).nullable(),
  upgrade: postgresUpgradeSchema.nullable(),
});
export type ServerDatabase = z.infer<typeof serverDatabaseSchema>;

type Request = (path: string, init: TransportRequestInit) => Promise<Response>;
const channelSchema = z.object({ channel: z.enum(['stable', 'staging']) });

/** The database calls and the update channel, bound to the client's `request`. */
export function serverDatabaseClient(
  request: Request,
  accepted: (body: unknown) => ServerUpdateOperation,
) {
  return {
    getServerUpdateChannel: async (): Promise<'stable' | 'staging'> => {
      const res = await request('/server/update-channel', { method: 'GET' });
      return channelSchema.parse(await res.json()).channel;
    },
    setServerUpdateChannel: async (
      channel: 'stable' | 'staging',
    ): Promise<'stable' | 'staging'> => {
      const res = await request('/server/update-channel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel }),
      });
      return channelSchema.parse(await res.json()).channel;
    },
    /** 503 on a deployment without an Updater: the caller shows no database section. */
    getServerDatabase: async (): Promise<ServerDatabase> => {
      const res = await request('/server/postgres', { method: 'GET' });
      return serverDatabaseSchema.parse(await res.json());
    },
    /**
     * Start the major upgrade the server offered. The key makes a retry or a double tap
     * join the operation already accepted instead of starting a second one.
     */
    requestPostgresUpgrade: async (input: {
      idempotencyKey: string;
      toMajor: number;
    }): Promise<ServerUpdateOperation> => {
      const res = await request('/server/postgres/upgrade', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      return accepted(await res.json());
    },
  };
}

/** What the Database card says, derived in one place so screen and tests agree. */
export function describeDatabaseCard(database: ServerDatabase): {
  version: string;
  tag: 'up-to-date' | 'pending' | 'unsupported' | 'unknown';
  note: string;
} | null {
  const running = database.running;
  if (running === null) return null;
  const version = running.version ?? String(running.major);
  if (database.support === 'unsupported')
    return {
      version,
      tag: 'unsupported',
      note: `This Verity release no longer maintains PostgreSQL ${String(running.major)}.`,
    };
  if (database.upToDate === false && database.maintainedVersion !== null)
    return {
      version,
      tag: 'pending',
      note: `${database.maintainedVersion} is installed with the next Verity Server update.`,
    };
  return {
    version,
    tag: database.upToDate === true ? 'up-to-date' : 'unknown',
    note: 'Security fixes are installed with Verity Server updates.',
  };
}

/** Ended operations, as the Server's `isTerminalOperationState` defines them. */
export function isEndedOperation(operation: ServerUpdateOperation): boolean {
  return ['completed', 'failed', 'rolled-back'].includes(operation.state);
}

/** The record phases in which the data volume is mid-upgrade (the Updater's
 *  `UNSETTLED_PHASES`); only the Updater's own work moves a record out of them. */
const UNSETTLED_UPGRADE_PHASES: ReadonlySet<string> = new Set([
  'staging',
  'staged',
  'switching',
  'switched',
  'releasing',
  'reverting',
]);
export function isUnsettledUpgrade(phase: PostgresUpgrade['phase']): boolean {
  return UNSETTLED_UPGRADE_PHASES.has(phase);
}

export const UPGRADE_STEPS = ['Download', 'Transfer data', 'Restart'] as const;
const DOWNLOAD_PHASES: readonly string[] = [
  'requested',
  'pulling',
  'verifying-image',
  'preflight',
  'creating-standby',
  'standby',
];
const TRANSFER_PHASES: readonly string[] = ['quiescing-old', 'handing-off-key'];

export type UpgradeProgress =
  | {
      readonly kind: 'running';
      readonly step: 0 | 1 | 2;
      /** Nothing can move this on by itself any more: the operation ended with the record
       *  mid-upgrade, or Verity no longer reports the operation at all. Usually a moment
       *  before it settles; the caller decides how long to wait, then reports this. */
      readonly settling?: 'unsettled' | 'untouched';
    }
  | { readonly kind: 'done' }
  | {
      readonly kind: 'failed';
      readonly reason: string | null;
      /** `put-back`: the old major serves its untouched data again. `untouched`: the
       *  operation ended before the window. `unsettled`: it ended mid-upgrade, and the
       *  operations guide's manual settling applies. */
      readonly outcome: 'put-back' | 'untouched' | 'unsettled';
    };

/**
 * Where an upgrade the device started stands. While Verity is offline the device learns
 * nothing, and that is exactly the transfer; the record, which outlives the operation,
 * settles the outcome once Verity answers again.
 */
export function describeUpgradeProgress(input: {
  updateId: string;
  operation: ServerUpdateOperation | null | undefined;
  /** `null`: no record; `undefined`: the record could not be read. */
  upgrade: PostgresUpgrade | null | undefined;
  reachable: boolean;
}): UpgradeProgress {
  const { operation, reachable } = input;
  const upgrade = input.upgrade?.updateId === input.updateId ? input.upgrade : null;
  // `undefined` is a record that could not be read, which is not the same as none.
  const recordKnown = input.upgrade !== undefined;
  // The record decides: the operation completes whether the upgrade was kept or put
  // back, because the Server image is the same on both sides.
  if (upgrade?.phase === 'released') return { kind: 'done' };
  if (upgrade?.phase === 'reverted')
    return { kind: 'failed', reason: upgrade.failure, outcome: 'put-back' };
  const own = operation?.updateId === input.updateId ? operation : null;
  if (own?.state === 'failed' || own?.state === 'rolled-back')
    return {
      kind: 'failed',
      reason: upgrade?.failure ?? null,
      // A record still mid-upgrade has not been put back, whatever the operation says.
      outcome:
        upgrade !== null && isUnsettledUpgrade(upgrade.phase)
          ? 'unsettled'
          : own.state === 'rolled-back'
            ? 'put-back'
            : 'untouched',
    };
  // Only without a record (an Updater that cannot report one) is completion the outcome.
  if (own?.state === 'completed' && upgrade === null && recordKnown) return { kind: 'done' };
  // Completed without the copy ever starting: the Updater ran it as a plain redeploy.
  if (own?.state === 'completed' && upgrade?.phase === 'requested')
    return { kind: 'failed', reason: null, outcome: 'untouched' };
  if (!reachable) return { kind: 'running', step: 1 };
  if (own?.state === 'completed') return { kind: 'running', step: 2, settling: 'unsettled' };
  if (own === null)
    // Replaced or cleared: the record alone says whether the volume was touched.
    return upgrade !== null && isUnsettledUpgrade(upgrade.phase)
      ? { kind: 'running', step: 2, settling: 'unsettled' }
      : { kind: 'running', step: 0, settling: 'untouched' };
  if (DOWNLOAD_PHASES.includes(own.phase)) return { kind: 'running', step: 0 };
  if (TRANSFER_PHASES.includes(own.phase)) return { kind: 'running', step: 1 };
  return { kind: 'running', step: 2 };
}

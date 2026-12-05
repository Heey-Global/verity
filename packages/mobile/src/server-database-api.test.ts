import { describe, expect, it } from 'vitest';

import type { ServerUpdateOperation } from './api.js';
import {
  describeDatabaseCard,
  describeUpgradeProgress,
  serverDatabaseSchema,
  type PostgresUpgrade,
  type ServerDatabase,
} from './server-database-api.js';

const SERVER = `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`;
const ID = '0b6f1d6e-7f3a-4c55-9a51-2f1a3c4d5e6f';
const database: ServerDatabase = {
  running: { major: 18, version: '18.7' },
  maintainedVersion: '18.7',
  upToDate: true,
  support: 'supported',
  offer: { toMajor: 19 },
  upgrade: null,
};
const operation = (
  phase: ServerUpdateOperation['phase'],
  state: ServerUpdateOperation['state'],
): ServerUpdateOperation => ({
  updateId: ID,
  state,
  phase,
  step: 1,
  totalSteps: 16,
  generation: 3,
  previousDigest: SERVER,
  targetDigest: SERVER,
  failureCode: null,
  startedAt: '2026-12-05T08:00:00.000Z',
  updatedAt: '2026-12-05T08:00:00.000Z',
});
const record = (
  phase: PostgresUpgrade['phase'],
  failure: string | null = null,
): PostgresUpgrade => ({
  updateId: ID,
  fromMajor: 18,
  toMajor: 19,
  phase,
  failure,
  updatedAt: '2026-12-05T08:00:00.000Z',
});

describe('the Database card', () => {
  it('parses what GET /server/postgres answers', () => {
    expect(serverDatabaseSchema.parse(database)).toEqual(database);
  });

  it('says fixes arrive with Server updates, since there is no separate install', () => {
    expect(describeDatabaseCard(database)).toEqual({
      version: '18.7',
      tag: 'up-to-date',
      note: 'Security fixes are installed with Verity Server updates.',
    });
  });

  it('names the maintained version a host that is behind receives next', () => {
    const card = describeDatabaseCard({
      ...database,
      running: { major: 18, version: '18.6' },
      upToDate: false,
    });
    expect(card).toMatchObject({ version: '18.6', tag: 'pending' });
    expect(card?.note).toContain('18.7');
  });

  it('shows nothing for a database the Updater could not read', () => {
    expect(describeDatabaseCard({ ...database, running: null })).toBeNull();
  });
});

describe('the progress of an upgrade the device started', () => {
  const progress = (
    op: ServerUpdateOperation | null,
    upgrade: PostgresUpgrade | null | undefined,
    reachable = true,
  ) => describeUpgradeProgress({ updateId: ID, operation: op, upgrade, reachable });

  it('downloads while the old Server still serves', () => {
    expect(progress(operation('pulling', 'preparing'), record('requested'))).toEqual({
      kind: 'running',
      step: 0,
    });
  });

  // Offline is the transfer window: the device learns nothing else while it lasts.
  it('reads an unreachable Verity as the transfer', () => {
    expect(progress(operation('pulling', 'preparing'), record('requested'), false)).toEqual({
      kind: 'running',
      step: 1,
    });
  });

  it('restarts once the new Server is being activated', () => {
    expect(progress(operation('checking-candidate', 'activating'), record('switched'))).toEqual({
      kind: 'running',
      step: 2,
    });
  });

  it('is done when the upgrade was kept', () => {
    expect(progress(operation('completed', 'completed'), record('released'))).toEqual({
      kind: 'done',
    });
  });

  // The operation completes either way: the Server image is the same on both sides.
  it('reports a put-back upgrade with its reason even though the operation completed', () => {
    expect(
      progress(operation('completed', 'completed'), record('reverted', 'copy differs')),
    ).toEqual({ kind: 'failed', reason: 'copy differs', outcome: 'put-back' });
  });

  it('keeps waiting while the record settles after the operation completed', () => {
    expect(progress(operation('completed', 'completed'), record('reverting'))).toEqual({
      kind: 'running',
      step: 2,
      settling: 'unsettled',
    });
  });

  it('reports a failure before the window as nothing touched', () => {
    expect(progress(operation('failed', 'failed'), record('requested'))).toEqual({
      kind: 'failed',
      reason: null,
      outcome: 'untouched',
    });
  });

  it('reads a completed operation that never started the copy as nothing touched', () => {
    expect(progress(operation('completed', 'completed'), record('requested'))).toEqual({
      kind: 'failed',
      reason: null,
      outcome: 'untouched',
    });
  });

  // "Your data is unchanged" would be a claim about a revert that never finished.
  it('does not call an operation that ended mid-upgrade put back', () => {
    expect(progress(operation('rolled-back', 'rolled-back'), record('reverting', 'x'))).toEqual({
      kind: 'failed',
      reason: 'x',
      outcome: 'unsettled',
    });
  });

  // An operation replaced or cleared under the screen cannot move it on any more.
  it('waits on an upgrade whose operation Verity no longer reports', () => {
    expect(progress(null, record('requested'))).toEqual({
      kind: 'running',
      step: 0,
      settling: 'untouched',
    });
    expect(progress(null, record('switched'))).toEqual({
      kind: 'running',
      step: 2,
      settling: 'unsettled',
    });
  });

  // A damaged record answers 503 while the operation completes; that is not success.
  it('does not call a completed operation done while its record cannot be read', () => {
    expect(progress(operation('completed', 'completed'), undefined)).toEqual({
      kind: 'running',
      step: 2,
      settling: 'unsettled',
    });
  });

  it('ignores an older upgrade record', () => {
    const older = { ...record('reverted', 'old'), updateId: 'another' };
    expect(progress(operation('pulling', 'preparing'), older)).toEqual({
      kind: 'running',
      step: 0,
    });
  });
});

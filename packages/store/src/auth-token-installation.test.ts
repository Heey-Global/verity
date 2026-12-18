import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

const MEMBER = '00000000-0000-4000-8000-0000000000aa';
const KEY = 'installation-key-a';

describe('pending pairings and installation keys', () => {
  let ctx: TestDb;
  beforeAll(async () => {
    ctx = await createTestDb();
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  const ids = async (): Promise<string[]> =>
    (await ctx.store.listAuthTokens()).map((record) => record.id).sort();

  it('replaces the older entries of the same installation only once the new pairing is used', async () => {
    await ctx.store.insertAuthToken({ id: 'old', tokenHash: 'h-old', installationKey: KEY });
    await ctx.store.insertAuthToken({
      id: 'new',
      tokenHash: 'h-new',
      installationKey: KEY,
      pendingUntil: Date.now() + 60_000,
    });
    // Until the new pairing is used, an aborted re-pair must leave the old access intact.
    expect(await ids()).toEqual(['new', 'old']);

    expect(await ctx.store.confirmAuthToken('new')).toEqual({
      confirmed: true,
      replacedIds: ['old'],
    });
    const [record] = await ctx.store.listAuthTokens();
    expect(await ids()).toEqual(['new']);
    expect(record?.pendingUntil).toBeNull();
    expect(record?.lastSeenAt).not.toBeNull();
    expect(await ctx.store.confirmAuthToken('new')).toEqual({
      confirmed: false,
      reason: 'already-confirmed',
    });
  });

  it('keeps entries without proof, of another person, or still pending', async () => {
    await sql`insert into users (id, role, status) values (${MEMBER}, 'member', 'active')`.execute(
      ctx.db,
    );
    const pending = Date.now() + 60_000;
    await ctx.store.insertAuthToken({ id: 'legacy', tokenHash: 'h-legacy' });
    await ctx.store.insertAuthToken({ id: 'other-key', tokenHash: 'h-k', installationKey: 'b' });
    await ctx.store.insertAuthToken({
      id: 'member',
      tokenHash: 'h-member',
      installationKey: KEY,
      userId: MEMBER,
    });
    await ctx.store.insertAuthToken({
      id: 'parallel',
      tokenHash: 'h-parallel',
      installationKey: KEY,
      pendingUntil: pending,
    });
    await ctx.store.insertAuthToken({
      id: 'new',
      tokenHash: 'h-new',
      installationKey: KEY,
      pendingUntil: pending,
    });

    expect(await ctx.store.confirmAuthToken('new')).toEqual({ confirmed: true, replacedIds: [] });
    expect(await ids()).toEqual(['legacy', 'member', 'new', 'other-key', 'parallel']);
  });

  it('never confirms a lapsed pairing and deletes it, journalled for backups', async () => {
    await sql`update backup_policy set journal_enabled = true where id = 1`.execute(ctx.db);
    await ctx.store.insertAuthToken({ id: 'old', tokenHash: 'h-old', installationKey: KEY });
    await ctx.store.insertAuthToken({
      id: 'lapsed',
      tokenHash: 'h-lapsed',
      installationKey: KEY,
      pendingUntil: Date.now() - 1,
    });

    expect(await ctx.store.confirmAuthToken('lapsed')).toEqual({
      confirmed: false,
      reason: 'expired',
    });
    expect(await ctx.store.deleteLapsedPendingAuthTokens()).toEqual(['lapsed']);
    expect(await ids()).toEqual(['old']);
    expect((await ctx.store.listBackupRevocations()).map((entry) => entry.deviceId)).toEqual([
      'lapsed',
    ]);
  });

  it('confirms nothing for a pairing revoked before its first request', async () => {
    await ctx.store.insertAuthToken({ id: 'old', tokenHash: 'h-old', installationKey: KEY });
    await ctx.store.insertAuthToken({
      id: 'new',
      tokenHash: 'h-new',
      installationKey: KEY,
      pendingUntil: Date.now() + 60_000,
    });
    await ctx.store.deleteAuthToken('new');
    expect(await ctx.store.confirmAuthToken('new')).toEqual({
      confirmed: false,
      reason: 'missing',
    });
    expect(await ids()).toEqual(['old']);
  });

  it('binds an installation key once and never overwrites it', async () => {
    await ctx.store.insertAuthToken({ id: 'device', tokenHash: 'h-device' });
    expect(await ctx.store.setAuthTokenInstallationKey('device', KEY)).toEqual({
      bound: true,
      replacedIds: [],
    });
    expect(await ctx.store.setAuthTokenInstallationKey('device', 'other')).toEqual({
      bound: false,
      replacedIds: [],
    });
    expect((await ctx.store.listAuthTokens())[0]?.installationKey).toBe(KEY);
  });

  it('replaces the confirmed twin of an installation when its key is bound later', async () => {
    // A pairing whose proof did not verify is stored without a key; when that
    // device binds the same key afterwards it is the same installation.
    await ctx.store.insertAuthToken({ id: 'old', tokenHash: 'h-old', installationKey: KEY });
    await ctx.store.insertAuthToken({ id: 'twin', tokenHash: 'h-twin' });
    await ctx.store.insertAuthToken({
      id: 'pending',
      tokenHash: 'h-pending',
      pendingUntil: Date.now() + 60_000,
    });
    // A pending device leaves replacing to its confirmation.
    expect(await ctx.store.setAuthTokenInstallationKey('pending', KEY)).toEqual({
      bound: true,
      replacedIds: [],
    });
    expect(await ctx.store.setAuthTokenInstallationKey('twin', KEY)).toEqual({
      bound: true,
      replacedIds: ['old'],
    });
    expect(await ids()).toEqual(['pending', 'twin']);
  });
});

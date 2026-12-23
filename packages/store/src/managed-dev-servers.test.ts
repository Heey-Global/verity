import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ManagedDevServerConflictError,
  ManagedDevServerInputError,
  ManagedDevServerPortsFullError,
  managedDevServerNameKey,
  normalizeManagedDevServerWorkdir,
  managedApprovalCovers,
} from './managed-dev-servers.js';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

let ctx: TestDb;

beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.store.upsertProject({
    id: 'p1',
    owner: 'heey-global',
    repo: 'verity',
    containerName: 'verity-p1',
    state: 'active',
  });
  for (const id of ['s1', 's2', 's3'])
    await ctx.store.createSession({
      sessionId: id,
      worktree: `/wt/${id}`,
      model: 'm',
      projectId: 'p1',
    });
});

const servers = () => ctx.store.managedDevServers;
const add = (name: string, command = 'node server.mjs', workdir?: string) =>
  servers().create({ projectId: 'p1', name, command, workdir });

describe('managed dev server entries', () => {
  // The name also names the sibling URL variable; two names that map to the same
  // variable would make one server's URL silently shadow the other's.
  it('rejects names that collide after normalization, on add and on rename', async () => {
    await add('my-api');
    await expect(add('My API')).rejects.toBeInstanceOf(ManagedDevServerConflictError);
    const web = await add('web');
    await expect(servers().update(web.id, { name: 'my_api' })).rejects.toBeInstanceOf(
      ManagedDevServerConflictError,
    );
    expect(managedDevServerNameKey('  Curtis demo! ')).toBe('CURTIS_DEMO');
  });

  it('keeps the subdirectory relative and inside the worktree', () => {
    expect(normalizeManagedDevServerWorkdir(undefined)).toBe('.');
    expect(normalizeManagedDevServerWorkdir('./apps//web/')).toBe('apps/web');
    expect(() => normalizeManagedDevServerWorkdir('/etc')).toThrow(ManagedDevServerInputError);
    expect(() => normalizeManagedDevServerWorkdir('apps/../../x')).toThrow(
      ManagedDevServerInputError,
    );
  });

  // Approval is for what the operator saw. An agent edit between seeing and
  // tapping must not inherit it, and an edit afterwards must void it.
  it('approves only the command the operator saw and voids it on change', async () => {
    const demo = await add('Demo', 'node server.mjs --port {port}', 'curtis-voice');
    expect(demo.approved).toBe(false);
    expect(
      await servers().approve(demo.id, { command: 'node other.mjs', workdir: 'curtis-voice' }),
    ).toBeUndefined();
    const approved = await servers().approve(demo.id, {
      command: 'node server.mjs --port {port}',
      workdir: 'curtis-voice',
    });
    expect(approved?.approved).toBe(true);
    const changed = await servers().update(demo.id, { command: 'node evil.mjs' });
    expect(changed?.approved).toBe(false);
    // The previously approved values still count for a restart that runs them.
    expect(
      await servers().isApproved(demo.id, 'node server.mjs --port {port}', 'curtis-voice'),
    ).toBe(true);
    expect(await servers().isApproved(demo.id, 'node evil.mjs', 'curtis-voice')).toBe(false);
  });

  // The signed statement names the command, directory and secrets it covers (ADR 0038).
  // Left in place after an edit, it would keep looking like a valid approval of a
  // configuration nobody signed, until the Safe refuses it at the next start.
  it('keeps a device-signed approval only with the approval that carried it', async () => {
    const demo = await add('Signed', 'npm run dev');
    const signed = { statement: { approvalId: 'first' }, signature: 'sig' };
    const approve = (deviceApproval?: unknown) =>
      servers().approve(demo.id, { command: 'npm run dev', workdir: '.', deviceApproval });
    await approve(signed);
    expect(await servers().approvedDeviceApproval(demo.id)).toEqual(signed);
    await servers().clearDeviceApproval(demo.id, 'other');
    expect(await servers().approvedDeviceApproval(demo.id)).toEqual(signed);
    await servers().clearDeviceApproval(demo.id, 'first');
    expect(await servers().approvedDeviceApproval(demo.id)).toBeUndefined();
    await approve(signed);
    await approve();
    expect(await servers().approvedDeviceApproval(demo.id)).toBeUndefined();
    await approve(signed);
    await servers().update(demo.id, { name: 'Renamed' });
    expect(await servers().approvedDeviceApproval(demo.id)).toEqual(signed);
    // A form saved without changes sends its fields again.
    await servers().update(demo.id, { command: 'npm run dev', workdir: '.', secretBindings: [] });
    expect(await servers().approvedDeviceApproval(demo.id)).toEqual(signed);
    await servers().update(demo.id, { command: 'npm run start' });
    expect(await servers().approvedDeviceApproval(demo.id)).toBeUndefined();
  });

  // Allow once and Allow for this session name the session and, for once, the end; the
  // answers of different sessions stand side by side.
  it("keeps each session's answer and checks a start against its own", async () => {
    const demo = await add('Scoped', 'npm run dev');
    const until = Date.parse('2026-12-23T10:05:00Z');
    const approve = (
      scope?: { sessionId: string; until: number | null },
      command = 'npm run dev',
    ) => servers().approve(demo.id, { command, workdir: '.', ...(scope ? { scope } : {}) });
    await approve({ sessionId: 's1', until: null });
    const record = await approve({ sessionId: 's2', until });
    expect(record).toMatchObject({
      approved: true,
      approvedSessions: [
        { sessionId: 's1', until: null },
        { sessionId: 's2', until },
      ],
    });
    const start = (sessionId: string, now: number) =>
      servers().isApproved(demo.id, 'npm run dev', '.', [], { sessionId, now });
    expect(await start('s2', until - 1)).toBe(true);
    expect(await start('s2', until)).toBe(false);
    // The second session's Allow once leaves the first one's session answer in place.
    expect(await start('s1', until + 86_400_000)).toBe(true);
    expect(await start('s3', until - 1)).toBe(false);
    // What already runs is checked without a start and keeps its approval.
    expect(await servers().isApproved(demo.id, 'npm run dev', '.')).toBe(true);
    expect(managedApprovalCovers(record!, 's1')).toBe(true);
    // A session answering again replaces only its own answer.
    await approve({ sessionId: 's1', until });
    expect(await start('s1', until)).toBe(false);
    expect(await start('s2', until - 1)).toBe(true);
    // A changed command drops every earlier session's answer.
    await servers().update(demo.id, { command: 'npm run start' });
    await approve({ sessionId: 's2', until: null }, 'npm run start');
    expect(
      await servers().isApproved(demo.id, 'npm run start', '.', [], { sessionId: 's1', now: 0 }),
    ).toBe(false);
    // An approval without a scope, as older apps send it, covers every session.
    await approve(undefined, 'npm run start');
    expect(
      await servers().isApproved(demo.id, 'npm run start', '.', [], { sessionId: 's3', now: 0 }),
    ).toBe(true);
  });
});

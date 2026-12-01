import Fastify from 'fastify';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { CONTROL_PLANE_PROJECT_ID, ensureControlPlaneProject } from './control-plane-project.js';
import { createServerMonitor } from './metrics/server-monitor.js';
import type { ServerContext } from './server-context.js';
import { installSessionProjectAudit } from './session-project-audit.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterEach(async () => truncateAll(ctx.db));
afterAll(async () => ctx.close());

/** Old sessions on the instance, the old Verity Control session, a project session. */
async function seed(): Promise<void> {
  await ctx.store.createProject({
    id: 'p1',
    kind: 'github',
    owner: 'acme',
    repo: 'app',
    cloneDir: 'app',
    containerName: 'app',
    state: 'active',
  });
  await ctx.store.createSession({ sessionId: 'old', worktree: '/wt/old', model: 'm' });
  await ctx.store.createSession({ sessionId: 'older', worktree: '/wt/older', model: 'm' });
  await ctx.store.createSession({
    sessionId: 'control',
    worktree: '/wt/control',
    model: 'm',
    name: 'Verity Control',
  });
  await ctx.store.createSession({
    sessionId: 'feature',
    worktree: '/wt/feature',
    model: 'm',
    projectId: 'p1',
  });
}

/** Starts a server with the audit and waits for its background pass. */
async function audit() {
  const app = Fastify();
  const monitor = createServerMonitor({ store: undefined, version: '9.9.9' });
  const invalidated: string[] = [];
  installSessionProjectAudit(app, {
    deps: { eventStore: ctx.store },
    monitor,
    resources: { invalidate: (path: string) => invalidated.push(path) },
  } as unknown as Pick<ServerContext, 'deps' | 'monitor' | 'resources'>);
  try {
    await app.ready();
    await vi.waitFor(() =>
      expect(monitor.report('hashed').dataQuality.sessionsWithoutProject).not.toBeNull(),
    );
    return { report: monitor.report('hashed').dataQuality, invalidated };
  } finally {
    monitor.close();
    await app.close();
  }
}

const projectOf = async (id: string) => (await ctx.store.getSession(id))?.projectId;

// A session without a project keeps every device listing it watching the
// whole session list. In advanced mode Verity Control is a project of its own,
// and the sessions that ran on the instance belong there; a pass that left
// them would keep the server rebuilding the list every thirty seconds.
it('gives sessions without a project to Verity Control in advanced mode', async () => {
  await seed();
  await ctx.store.updateVeritySettings({ advancedModeEnabled: true });
  const { report, invalidated } = await audit();
  expect(report).toEqual({ sessionsWithoutProject: 0, sessionsAdoptedIntoControl: 3 });
  for (const id of ['old', 'older', 'control'])
    expect(await projectOf(id)).toBe(CONTROL_PLANE_PROJECT_ID);
  expect(await projectOf('feature')).toBe('p1');
  // Devices showing the list read it again and see the sessions moved.
  expect(invalidated).toEqual(['/sessions']);
  // A second start finds nothing left to move.
  expect((await audit()).report).toEqual({
    sessionsWithoutProject: 0,
    sessionsAdoptedIntoControl: 0,
  });
});

// Outside advanced mode the Verity Control project is hidden: moving sessions
// there would hide them. They are counted, the Verity Control session aside.
it('only counts sessions without a project outside advanced mode', async () => {
  await seed();
  const { report, invalidated } = await audit();
  expect(report).toEqual({ sessionsWithoutProject: 2, sessionsAdoptedIntoControl: null });
  for (const id of ['old', 'older', 'control']) expect(await projectOf(id)).toBeNull();
  expect(invalidated).toEqual([]);
});

// The audit reads the sessions, then moves them. A session that gained a
// project in between must keep it: the move must not take a project's session.
it('leaves a session alone that has a project by the time it is moved', async () => {
  await seed();
  await ensureControlPlaneProject(ctx.store);
  const moved = await ctx.store.sessionMoves.adoptIntoProject(
    ['old', 'feature'],
    CONTROL_PLANE_PROJECT_ID,
  );
  expect(moved).toEqual(['old']);
  expect(await projectOf('feature')).toBe('p1');
});

it('starts without the count when the sessions cannot be read', async () => {
  const app = Fastify();
  const monitor = createServerMonitor({ store: undefined, version: '9.9.9' });
  installSessionProjectAudit(app, {
    deps: { eventStore: { listSessions: () => Promise.reject(new Error('down')) } },
    monitor,
    resources: { invalidate: () => undefined },
  } as unknown as Pick<ServerContext, 'deps' | 'monitor' | 'resources'>);
  await app.ready();
  try {
    expect(monitor.report('hashed').dataQuality).toEqual({
      sessionsWithoutProject: null,
      sessionsAdoptedIntoControl: null,
    });
  } finally {
    monitor.close();
    await app.close();
  }
});

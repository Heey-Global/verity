import Fastify from 'fastify';
import type { SessionRecord } from '@verity/store';
import { expect, it, vi } from 'vitest';
import { createServerMonitor } from './metrics/server-monitor.js';
import type { ServerContext } from './server-context.js';
import { installSessionProjectAudit } from './session-project-audit.js';

const session = (name: string | null, projectId: string | null) =>
  ({ sessionId: `${name}-${projectId}`, name, projectId }) as SessionRecord;

// Sessions outside a project keep the server watching the whole session list
// and should not exist besides Verity Control. Nothing deletes them on its own,
// so a count that silently stayed empty would hide them for good.
it('counts sessions without a project other than Verity Control into the report', async () => {
  const app = Fastify();
  const monitor = createServerMonitor({ store: undefined, version: '9.9.9' });
  expect(monitor.report('hashed').dataQuality).toEqual({ sessionsWithoutProject: null });
  const sessions = [
    session('Verity Control', null),
    session('Concierge', null),
    session('Verity Control', 'p1'),
    session('Feature', 'p1'),
    session('Old chat', null),
    session(null, null),
  ];
  installSessionProjectAudit(app, {
    deps: { eventStore: { listSessions: async () => sessions } },
    monitor,
  } as unknown as Pick<ServerContext, 'deps' | 'monitor'>);
  await app.ready();
  try {
    await vi.waitFor(() =>
      expect(monitor.report('hashed').dataQuality).toEqual({ sessionsWithoutProject: 2 }),
    );
  } finally {
    monitor.close();
    await app.close();
  }
});

it('starts without the count when the sessions cannot be read', async () => {
  const app = Fastify();
  const monitor = createServerMonitor({ store: undefined, version: '9.9.9' });
  installSessionProjectAudit(app, {
    deps: { eventStore: { listSessions: () => Promise.reject(new Error('down')) } },
    monitor,
  } as unknown as Pick<ServerContext, 'deps' | 'monitor'>);
  await app.ready();
  try {
    expect(monitor.report('hashed').dataQuality).toEqual({ sessionsWithoutProject: null });
  } finally {
    monitor.close();
    await app.close();
  }
});

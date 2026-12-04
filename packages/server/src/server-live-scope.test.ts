import { expect, it } from 'vitest';
import { liveOverviewScope } from './server-live.js';

const store = (administrators: string[], readable: Record<string, string[]>) => ({
  isActiveAdministrator: async (userId: string) => administrators.includes(userId),
  listReadableProjectIds: async (userId: string) => readable[userId] ?? [],
});

// The same scope decides which project topics a connection may follow. No
// membership grants the Verity Control project, so an administrator scoped to
// their readable projects could not follow it: their session list never
// counted as covered and the server rebuilt it every thirty seconds.
it('scopes an administrator to every session, as the session list does', async () => {
  expect(await liveOverviewScope(store(['admin'], { admin: ['p1'] }), 'admin')).toEqual({
    all: true,
  });
});

it('scopes anyone else to their readable projects and no session outside one', async () => {
  expect(await liveOverviewScope(store([], { mara: ['p1'] }), 'mara')).toEqual({
    all: false,
    projectIds: new Set(['p1']),
    unassigned: false,
  });
});

it('scopes the single operator without accounts to everything', async () => {
  expect(await liveOverviewScope(store([], {}), undefined)).toEqual({ all: true });
});

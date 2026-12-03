import { expect, it, vi } from 'vitest';
import type { VerityClient } from '../api.js';
import { FakeTransport } from '../live/testing.js';
import { SessionModel } from './session.js';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// The session screen locks Send, Allow and file changes from this field; were the
// model to drop it, a reader would be offered every action again, with nothing
// failing until the server refuses the press.
it('hands the viewer’s rights from session detail to the screen', async () => {
  const viewer = {
    canExecute: false,
    canCode: false,
    canManage: false,
    isAdministrator: false,
    canDelete: false,
  };
  const api = {
    getSession: vi.fn().mockResolvedValue({ resumable: true, status: 'idle', viewer }),
    getActivity: vi.fn().mockResolvedValue({ busy: false, queued: [] }),
    getBoundedHistory: vi.fn().mockResolvedValue({
      contract: 'bounded-history-v1',
      kind: 'page',
      snapshotSeq: 0,
      beforeSeq: 0,
      events: [],
      hasMore: false,
    }),
  };
  const model = new SessionModel({
    client: api as unknown as VerityClient,
    sessionId: 's1',
    transport: new FakeTransport(),
  });
  try {
    model.start();
    await flush();
    expect(model.state.viewer).toEqual(viewer);
  } finally {
    model.stop();
  }
});

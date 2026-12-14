import type { VerityClient } from '@verity/mobile';
import { act, renderHook } from '@testing-library/react-native';

import { registerPendingSession } from './pendingSessions';
import { createSessionConfirmingWarnings } from './startSession';
import { useStartSessionInPane } from './useStartSessionInPane';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('./pendingSessions', () => ({
  newSessionId: () => 'minted',
  registerPendingSession: jest.fn(),
}));
jest.mock('./startSession', () => ({
  createSessionConfirmingWarnings: jest.fn().mockResolvedValue({ existing: false }),
}));

const client = {} as VerityClient;

async function setup(keepEdits: boolean) {
  const calls: string[] = [];
  const pane = {
    // A pane holding unsaved edits the person decides to keep never runs the action.
    afterDiscard: (action: () => void) => (keepEdits ? undefined : action()),
    close: () => calls.push('close'),
  };
  const onCreated = jest.fn();
  const onSelect = jest.fn((id: string) => calls.push(`select ${id}`));
  const { result } = await renderHook(() =>
    useStartSessionInPane({ client, pane, onCreated, onSelect }),
  );
  return { start: result.current, calls, onCreated, onSelect };
}

beforeEach(() => jest.clearAllMocks());

// Kept edits must stop the create itself, not only the selection: a session
// created there would run on the server with no chat anyone opened.
it('creates nothing when the person keeps unsaved edits in the pane', async () => {
  const { start, onSelect } = await setup(true);
  start('p/1');
  expect(registerPendingSession).not.toHaveBeenCalled();
  expect(createSessionConfirmingWarnings).not.toHaveBeenCalled();
  expect(onSelect).not.toHaveBeenCalled();
});

it('closes what covers the pane, selects the minted id, and reports the create', async () => {
  const { start, calls, onCreated } = await setup(false);
  start('p/1');
  expect(calls).toEqual(['close', 'select minted']);
  expect(registerPendingSession).toHaveBeenCalledWith('minted', expect.any(Promise));
  expect(createSessionConfirmingWarnings).toHaveBeenCalledWith(client, {
    sessionId: 'minted',
    projectId: 'p/1',
  });
  await act(async () => undefined);
  expect(onCreated).toHaveBeenCalledTimes(1);
});

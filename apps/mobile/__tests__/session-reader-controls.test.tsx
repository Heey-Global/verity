import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { VerityClient } from '@verity/mobile';

import { QueuedMessages } from '../components/session/QueuedMessages';
import { BranchSwitcherSheet } from '../components/session/SessionSwitchers';
import type { UseBranches } from '../hooks/useBranches';

jest.mock('expo-router', () => ({ router: { push: jest.fn() }, useFocusEffect: jest.fn() }));
jest.mock('../components/project/SessionRepositories', () => ({
  SessionRepositories: () => null,
}));

// Controls on the session screen that would send a request the server refuses
// for a member who may only read (ADR 0023 §1).

const queued = [{ id: 'q1', text: 'Also update the README' }];

it('lets a member who may run the session take a queued message back', async () => {
  const onRetract = jest.fn();
  await render(<QueuedMessages items={queued} onRetract={onRetract} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Edit this queued message' }));
  expect(onRetract).toHaveBeenCalledWith('q1');
});

// Retracting cancels the queued turn, which needs Execute.
it('shows a reader the queued message without offering to edit it', async () => {
  await render(<QueuedMessages items={queued} onRetract={undefined} />);
  expect(screen.getByText('Also update the README')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Edit this queued message' })).toBeNull();
  expect(screen.getByText('⧖ waiting to send')).toBeTruthy();
});

function branches(): UseBranches {
  return {
    current: 'feature/login',
    switchable: ['main'],
    previewable: ['fix/header'],
    loading: false,
    error: undefined,
    switchTo: jest.fn(),
  } as unknown as UseBranches;
}

it('offers switching, previewing and creating branches with Code', async () => {
  await render(
    <BranchSwitcherSheet
      client={{} as VerityClient}
      sessionId="s1"
      branches={branches()}
      onClose={jest.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: 'Switch to branch main' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Preview pushed branch fix/header' })).toBeTruthy();
  expect(screen.getByLabelText('New branch name')).toBeTruthy();
});

// Every branch change goes through `POST /sessions/:id/branch`, which needs Code.
it('only names the current branch to a member without Code', async () => {
  await render(
    <BranchSwitcherSheet
      client={{} as VerityClient}
      sessionId="s1"
      branches={branches()}
      canSwitch={false}
      onClose={jest.fn()}
    />,
  );
  expect(screen.getByText('feature/login')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Switch to branch main' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Preview pushed branch fix/header' })).toBeNull();
  expect(screen.queryByLabelText('New branch name')).toBeNull();
});

// Chips, Try again, a restored draft, dictation and the plan's decisions all
// start a turn. The screen locks them through one wrapper that refuses while the
// person may not run the session; a path that called the model directly would
// send for a reader and only fail at the server.
it('starts every turn on the session screen through the rights check', () => {
  const source = readFileSync(join(__dirname, '../app/session/[id].tsx'), 'utf8');
  const direct = source.match(/\bsendSessionTurn\b/g) ?? [];
  // The rename from the model, its type, the guarded call and its dependencies.
  expect(direct).toHaveLength(4);
  expect(source).toContain('(readOnly ? Promise.resolve(false) : sendSessionTurn(...turn))');
});

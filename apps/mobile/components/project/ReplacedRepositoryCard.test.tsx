import type { VerityClient } from '@verity/mobile';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { ReplacedRepositoryCard } from './ReplacedRepositoryCard';

function client(decide = jest.fn(() => Promise.resolve())) {
  return { client: { replacedRepository: { decide } } as unknown as VerityClient, decide };
}

it.each([
  ['Upload previous history', 'push'],
  ['Start empty', 'start-empty'],
] as const)('sends "%s" as %s and reports the decision', async (label, action) => {
  const { client: api, decide } = client();
  const onDecided = jest.fn();
  await render(
    <ReplacedRepositoryCard
      client={api}
      projectId="p1"
      repository="heey-global/sellfast"
      onDecided={onDecided}
    />,
  );
  expect(screen.getByText('heey-global/sellfast was recreated on GitHub')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: label }));
  await waitFor(() => expect(onDecided).toHaveBeenCalled());
  expect(decide).toHaveBeenCalledWith('p1', action);
});

// A failed decision must stay visible: otherwise the card would look answered
// while the old history still waits and nothing was settled.
it('keeps the card and shows why the decision failed', async () => {
  const { client: api } = client(jest.fn(() => Promise.reject(new Error('update failed'))));
  const onDecided = jest.fn();
  await render(
    <ReplacedRepositoryCard
      client={api}
      projectId="p1"
      repository="heey-global/sellfast"
      onDecided={onDecided}
    />,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Start empty' }));
  expect(await screen.findByText('update failed')).toBeTruthy();
  expect(onDecided).not.toHaveBeenCalled();
});

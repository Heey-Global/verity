jest.mock('expo-router', () => ({ router: { push: jest.fn() }, Stack: { Screen: () => null } }));

import { fireEvent, render, screen } from '@testing-library/react-native';
import type { SafeSecret, VerityClient } from '@verity/mobile';

import { SecretDestinations } from './SecretDestinations';

const secret: SafeSecret = {
  id: 'secret-1',
  name: 'STRIPE_SECRET_KEY',
  usage: 'code',
  owner: 'project',
  ownedByYou: false,
  version: 2,
  reference: 'STRIPE_SECRET_KEY',
  createdBy: 'lena',
  createdAt: '2026-12-03T00:00:00.000Z',
  updatedBy: 'lena',
  updatedAt: '2026-12-03T00:00:00.000Z',
  destinations: ['api.stripe.com'],
};

function client() {
  const addDestination = jest.fn(async (_p: string, _s: string, host: string) => [
    'api.stripe.com',
    host,
  ]);
  return {
    client: {
      safeSecrets: { addDestination, removeDestination: jest.fn() },
    } as unknown as VerityClient,
    addDestination,
  };
}

it('adds a suggested destination for a known provider', async () => {
  const { client: verity, addDestination } = client();
  const onChanged = jest.fn();
  await render(
    <SecretDestinations
      client={verity}
      projectId="p1"
      secret={secret}
      canManage
      confirm={jest.fn()}
      onChanged={onChanged}
      onError={jest.fn()}
    />,
  );
  expect(screen.getByText('api.stripe.com')).toBeTruthy();
  await fireEvent.press(screen.getByText('Add destination'));
  // The secret's existing destination is not suggested again.
  expect(await screen.findByText('Suggested for Stripe')).toBeTruthy();
  await fireEvent.press(screen.getByText('connect.stripe.com'));
  // The sheet's own button, not the row that opened it.
  const buttons = screen.getAllByRole('button', { name: 'Add destination' });
  await fireEvent.press(buttons[buttons.length - 1]!);
  expect(addDestination).toHaveBeenCalledWith('p1', 'secret-1', 'connect.stripe.com');
  expect(onChanged).toHaveBeenCalledWith(['api.stripe.com', 'connect.stripe.com']);
});

it('shows a shared secret destinations without changing them', async () => {
  const { client: verity } = client();
  await render(
    <SecretDestinations
      client={verity}
      projectId="p2"
      secret={secret}
      managedIn="Website"
      canManage
      confirm={jest.fn()}
      onChanged={jest.fn()}
      onError={jest.fn()}
    />,
  );
  expect(screen.getByText(/Managed in Website/)).toBeTruthy();
  expect(screen.queryByText('Add destination')).toBeNull();
});

it('lists destinations without changing them for people without Manage', async () => {
  const { client: verity } = client();
  await render(
    <SecretDestinations
      client={verity}
      projectId="p1"
      secret={secret}
      canManage={false}
      confirm={jest.fn()}
      onChanged={jest.fn()}
      onError={jest.fn()}
    />,
  );
  expect(screen.getByText('api.stripe.com')).toBeTruthy();
  expect(screen.queryByText('Add destination')).toBeNull();
});

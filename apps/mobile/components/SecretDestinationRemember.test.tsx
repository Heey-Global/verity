import { fireEvent, render, screen } from '@testing-library/react-native';

import { createVerityClient } from '../lib/client';
import { SecretApprovalCard } from './SecretApprovalCard';

jest.mock('../lib/client', () => ({ createVerityClient: jest.fn(() => null) }));

const offered = {
  tool: 'verity_http_request',
  input: {
    secretAlias: 'STRIPE_SECRET_KEY',
    url: 'https://connect.stripe.com/oauth/token',
    method: 'POST',
    auth: { header: 'Authorization', scheme: 'Bearer' },
    secretDestination: {
      projectId: 'p1',
      host: 'connect.stripe.com',
      references: ['STRIPE_SECRET_KEY'],
    },
  },
  secretSource: { project: '', config: '', builtin: true as const },
};

function viewer(canManage: boolean) {
  jest.mocked(createVerityClient).mockReturnValue({
    getProject: jest.fn(async () => ({ viewer: { canManage } })),
  } as never);
}

const actions = () => ({
  allow: jest.fn(),
  allowAndRemember: jest.fn(),
  deny: jest.fn(),
  deciding: false,
  disabled: false,
});

it('lets a manager allow and remember the destination', async () => {
  viewer(true);
  const decide = actions();
  await render(<SecretApprovalCard request={offered} actions={decide} />);
  await screen.findByText('Remember this destination for the secret');
  // Standing grants stay available until the person chooses to remember the host.
  expect(screen.getByRole('button', { name: 'Allow this session' })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Allow once' }));
  expect(decide.allow).toHaveBeenCalledWith();
  await fireEvent.press(screen.getByText('Remember this destination for the secret'));
  expect(screen.queryByRole('button', { name: 'Allow this session' })).toBeNull();
  await fireEvent.press(await screen.findByRole('button', { name: 'Allow and remember' }));
  expect(decide.allowAndRemember).toHaveBeenCalledTimes(1);
});

it('tells everyone else this request is the only one', async () => {
  viewer(false);
  const decide = actions();
  await render(<SecretApprovalCard request={offered} actions={decide} />);
  await screen.findByText('Destination not remembered');
  expect(screen.queryByText('Remember this destination for the secret')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Allow once' }));
  expect(decide.allow).toHaveBeenCalledTimes(1);
  expect(decide.allowAndRemember).not.toHaveBeenCalled();
});

it('offers nothing where the decision cannot carry it', async () => {
  // A card without the action, such as a detached request, keeps its usual choices.
  viewer(true);
  const { allowAndRemember: _omitted, ...decide } = actions();
  await render(<SecretApprovalCard request={offered} actions={decide} />);
  expect(screen.queryByText('Remember this destination for the secret')).toBeNull();
  expect(screen.getByRole('button', { name: 'Allow this session' })).toBeTruthy();
});

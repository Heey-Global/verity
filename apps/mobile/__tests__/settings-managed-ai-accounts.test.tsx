import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
import type { VerityClient } from '@verity/mobile';

import { AiAccountView } from '../app/settings/ai-accounts/account';
import { ManagedAiAccountsView } from '../app/settings/services/managed-ai-accounts';
import { ManagedAiAccountView } from '../app/settings/services/managed-ai-accounts/[id]';
import { InviteView } from '../app/project/[id]/settings/invite';
import { holdingsLine, signedInLabel } from '../lib/managedAccounts';
import { mockBack, mockPush, resetSettingsHarness } from './support/settingsHarness';

afterEach(() => {
  resetSettingsHarness();
  jest.clearAllMocks();
});

const own = (patch: Record<string, unknown>) => ({
  provider: 'claude',
  baseUrl: null,
  models: [],
  updatedAt: '2026-11-13',
  label: null,
  managed: false,
  isDefault: false,
  ...patch,
});
const managed = (id: string, label: string, assignee: { id: string; name: string } | null) => ({
  id,
  provider: 'claude' as const,
  label,
  assignee,
  signIn: 'ok' as const,
  updatedAt: '2026-11-13T10:00:00.000Z',
});
const people = [
  { id: 'max', name: 'Max Mustermann' },
  { id: 'erika', name: 'Erika Musterfrau' },
];

describe('an account of the person', () => {
  // A managed account is the administrator's to renew or remove; offering
  // either to its holder would only end in a refusal from the server.
  it('lets the holder of a managed account only make it their default', async () => {
    const providerAccounts = { setDefault: jest.fn().mockResolvedValue(undefined) };
    const client = {
      providerAccounts,
      listProviderConnections: jest.fn().mockResolvedValue({
        connections: [
          own({ id: 'pro', label: 'Pro', isDefault: true }),
          own({ id: 'max', label: 'Max 20x', managed: true }),
        ],
        usesInstanceLogins: false,
      }),
    } as unknown as VerityClient;
    await render(<AiAccountView client={client} id="max" />);
    expect(await screen.findByText('Managed by the server administrator')).toBeOnTheScreen();
    expect(screen.queryByText('Remove account')).toBeNull();
    expect(screen.queryByText('Sign in again')).toBeNull();
    await fireEvent.press(screen.getByText('Default for Claude'));
    await waitFor(() => expect(providerAccounts.setDefault).toHaveBeenCalledWith('claude', 'max'));
  });

  it('removes one of their own accounts and goes back', async () => {
    const providerAccounts = { removeOwn: jest.fn().mockResolvedValue(undefined) };
    const client = {
      providerAccounts,
      listProviderConnections: jest.fn().mockResolvedValue({
        connections: [own({ id: 'pro', label: 'Pro', isDefault: true })],
        usesInstanceLogins: false,
      }),
    } as unknown as VerityClient;
    await render(<AiAccountView client={client} id="pro" />);
    await fireEvent.press(await screen.findByText('Sign in again'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/settings/ai-accounts/connect',
      params: { provider: 'claude', account: 'pro' },
    });
    await fireEvent.press(screen.getByText('Remove account'));
    await fireEvent.press(await screen.findByText('Remove'));
    await waitFor(() => expect(providerAccounts.removeOwn).toHaveBeenCalledWith('pro'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
  });
});

describe('managed AI accounts', () => {
  it('lists held and free accounts and signs a new one in as managed', async () => {
    const client = {
      providerAccounts: {
        listManaged: jest.fn().mockResolvedValue({
          accounts: [
            managed('a1', 'Max 20x', { id: 'max', name: 'Max Mustermann' }),
            managed('a2', 'Max 5x', null),
          ],
          people,
        }),
        getSharedOpenCode: jest.fn().mockResolvedValue({ access: null, people }),
      },
    } as unknown as VerityClient;
    await render(<ManagedAiAccountsView client={client} />);
    expect(
      await screen.findByLabelText('Claude · Max 20x, Max Mustermann, Connected'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Not assigned')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Add account'));
    await fireEvent.press(await screen.findByText('Codex'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/settings/ai-accounts/connect',
      params: { provider: 'codex', account: 'add', managed: '1' },
    });
  });

  // Taking an account from its holder stops their running turns; that must be
  // confirmed, and only the confirmed choice may reach the server.
  it('asks before taking an account from its holder, then reassigns it', async () => {
    const providerAccounts = {
      listManaged: jest.fn().mockResolvedValue({
        accounts: [
          managed('a1', 'Max 20x', { id: 'max', name: 'Max Mustermann' }),
          managed('a2', 'Max 5x', { id: 'max', name: 'Max Mustermann' }),
        ],
        people,
      }),
      assignManaged: jest.fn().mockResolvedValue(undefined),
    };
    await render(
      <ManagedAiAccountView client={{ providerAccounts } as unknown as VerityClient} id="a1" />,
    );
    expect(await screen.findByLabelText('Max Mustermann')).toBeOnTheScreen();
    expect(screen.getByText('Also has Claude · Max 5x')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Erika Musterfrau'));
    expect(providerAccounts.assignManaged).not.toHaveBeenCalled();
    await fireEvent.press(await screen.findByText('Reassign'));
    await waitFor(() => expect(providerAccounts.assignManaged).toHaveBeenCalledWith('a1', 'erika'));
  });

  it('describes who holds what and since when an account is signed in', () => {
    const accounts = [
      managed('a1', 'Max 20x', { id: 'max', name: 'Max' }),
      { ...managed('a2', 'Pro', { id: 'erika', name: 'Erika' }), provider: 'codex' as const },
    ];
    expect(holdingsLine('erika', accounts[0]!, accounts)).toBe('Has Codex · Pro');
    expect(holdingsLine('max', accounts[0]!, accounts)).toBeUndefined();
    const now = Date.parse('2026-11-16T10:00:00.000Z');
    expect(signedInLabel('2026-11-13T09:00:00.000Z', now)).toBe('Signed in 3 days ago');
    expect(signedInLabel('2026-11-16T08:00:00.000Z', now)).toBe('Signed in today');
  });
});

describe('inviting with a managed account', () => {
  const invitation = {
    id: '6f1c1b1e-1d2a-4c3b-9a8d-7e6f5a4b3c2d',
    inviteeName: 'Max',
    canExecute: true,
    state: 'open' as const,
    expiresAt: '2026-11-20T10:00:00.000Z',
    createdAt: '2026-11-13T10:00:00.000Z',
  };
  const inviting = () => {
    const create = jest.fn().mockResolvedValue({ invitation, linkFields: null });
    const client = {
      getProject: jest.fn().mockResolvedValue({ project: { id: 'p1', name: 'verity' } }),
      createProjectInvitation: create,
      networkShares: { listProjectFolders: jest.fn().mockResolvedValue([]) },
      providerAccounts: {
        listManaged: jest.fn().mockResolvedValue({
          accounts: [
            managed('a1', 'Max 20x', { id: 'erika', name: 'Erika' }),
            managed('a2', 'Max 5x', null),
          ],
          people,
        }),
      },
    } as unknown as VerityClient;
    return { client, create };
  };

  it('offers only free accounts and gives the chosen one', async () => {
    const { client, create } = inviting();
    await render(<InviteView client={client} projectId="p1" />);
    await fireEvent.changeText(screen.getByLabelText('Who are you inviting?'), 'Max');
    await fireEvent.press(await screen.findByLabelText('Claude · Max 5x'));
    expect(screen.queryByLabelText('Claude · Max 20x')).toBeNull();
    await fireEvent.press(screen.getByText('Create invitation'));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        'p1',
        expect.objectContaining({ managedConnectionId: 'a2' }),
      ),
    );
  });

  // Turns need Edit; an account given to a reader would sit unused and taken.
  it('gives no account to someone who may only read', async () => {
    const { client, create } = inviting();
    await render(<InviteView client={client} projectId="p1" />);
    await fireEvent.changeText(screen.getByLabelText('Who are you inviting?'), 'Max');
    await fireEvent.press(await screen.findByLabelText('Claude · Max 5x'));
    await fireEvent.press(screen.getByText('Can edit'));
    expect(screen.queryByLabelText('Claude · Max 5x')).toBeNull();
    await fireEvent.press(screen.getByText('Create invitation'));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]![1]).not.toHaveProperty('managedConnectionId');
  });
});

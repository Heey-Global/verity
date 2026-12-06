import { fireEvent, render, screen } from '@testing-library/react-native';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
import type { VerityClient } from '@verity/mobile';

import { AiAccountView } from '../app/settings/ai-accounts/account';
import { AiAccountsView } from '../app/settings/ai-accounts';
import { ManagedAiAccountsView } from '../app/settings/services/managed-ai-accounts';
import { ManagedAiAccountView } from '../app/settings/services/managed-ai-accounts/[id]';
import { mockPush, resetSettingsHarness } from './support/settingsHarness';

// An account whose sign-in the provider refused (ADR 0023 §3a) must read as
// such wherever it is listed, and lead to signing it in again: a row that
// still says "Connected" sends nobody to fix it until a turn is refused.

afterEach(() => {
  resetSettingsHarness();
  jest.clearAllMocks();
});

const managed = (id: string, label: string, signIn: 'ok' | 'expired') => ({
  id,
  provider: 'claude' as const,
  label,
  assignee: { id: 'lena', name: 'Lena Hoffmann' },
  signIn,
  updatedAt: '2026-11-13T10:00:00.000Z',
});
const own = (patch: Record<string, unknown>) => ({
  provider: 'claude',
  baseUrl: null,
  models: [],
  updatedAt: '2026-11-13',
  label: null,
  managed: false,
  isDefault: false,
  signIn: 'ok',
  ...patch,
});
const people = [{ id: 'lena', name: 'Lena Hoffmann' }];
const personal = (connections: unknown[]) =>
  ({
    providerAccounts: { setDefault: jest.fn() },
    listProviderConnections: jest
      .fn()
      .mockResolvedValue({ connections, usesInstanceLogins: false, namesAccounts: true }),
  }) as unknown as VerityClient;

/** Which of the two actions the screen shows first. */
const actions = () => {
  const tree = JSON.stringify(screen.toJSON());
  return ['Sign in again', 'Rename'].sort(
    (a, b) => tree.indexOf(`"${a}"`) - tree.indexOf(`"${b}"`),
  );
};

describe('for the administrator', () => {
  it('tells an expired managed account from a connected one', async () => {
    const client = {
      providerAccounts: {
        listManaged: jest.fn().mockResolvedValue({
          accounts: [managed('a1', 'Max 20x', 'expired'), managed('a2', 'Team', 'ok')],
          people,
        }),
        getSharedOpenCode: jest.fn().mockResolvedValue({ access: null, people }),
      },
    } as unknown as VerityClient;
    await render(<ManagedAiAccountsView client={client} />);
    expect(
      await screen.findByLabelText('Claude · Max 20x, Lena Hoffmann, Expired'),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Claude · Team, Lena Hoffmann, Connected')).toBeOnTheScreen();
  });

  it('leads an expired account with signing it in again', async () => {
    const providerAccounts = {
      listManaged: jest
        .fn()
        .mockResolvedValue({ accounts: [managed('a1', 'Max 20x', 'expired')], people }),
    };
    await render(
      <ManagedAiAccountView client={{ providerAccounts } as unknown as VerityClient} id="a1" />,
    );
    expect(await screen.findByText('Expired')).toBeOnTheScreen();
    expect(actions()).toEqual(['Sign in again', 'Rename']);
    await fireEvent.press(screen.getByText('Sign in again'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/settings/ai-accounts/connect',
      params: { provider: 'claude', account: 'a1', managed: '1' },
    });
  });

  it('keeps renaming first while the account works', async () => {
    const providerAccounts = {
      listManaged: jest
        .fn()
        .mockResolvedValue({ accounts: [managed('a1', 'Max 20x', 'ok')], people }),
    };
    await render(
      <ManagedAiAccountView client={{ providerAccounts } as unknown as VerityClient} id="a1" />,
    );
    expect(await screen.findByText('Connected')).toBeOnTheScreen();
    expect(actions()).toEqual(['Rename', 'Sign in again']);
  });
});

describe('for the person', () => {
  it('marks expired accounts and says whom to ask for a managed one', async () => {
    await render(
      <AiAccountsView
        client={personal([
          own({ id: 'pro', label: 'Pro', isDefault: true, signIn: 'expired' }),
          own({ id: 'max', label: 'Max 20x', managed: true, signIn: 'expired' }),
          own({ id: 'plus', label: 'Plus' }),
          own({
            id: 'team',
            label: 'Team',
            provider: 'codex',
            managed: true,
            isDefault: true,
            signIn: 'expired',
          }),
          own({ id: 'biz', label: 'Biz', provider: 'codex' }),
        ])}
      />,
    );
    expect(await screen.findByLabelText('Pro, Personal · Default, Expired')).toBeOnTheScreen();
    expect(
      screen.getByLabelText('Max 20x, Managed · ask your administrator, Expired'),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Plus, Personal, Connected')).toBeOnTheScreen();
    // The Expired tag takes the Default tag's place; the subtitle keeps it.
    expect(
      screen.getByLabelText('Team, Managed · Default · ask your administrator, Expired'),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Biz, Personal, Connected')).toBeOnTheScreen();
  });

  it('leads their own expired account with signing it in again', async () => {
    await render(
      <AiAccountView
        client={personal([own({ id: 'pro', label: 'Pro', isDefault: true, signIn: 'expired' })])}
        id="pro"
      />,
    );
    expect(await screen.findByText('Expired')).toBeOnTheScreen();
    expect(actions()).toEqual(['Sign in again', 'Rename']);
  });

  it('sends them to the administrator for an expired managed account', async () => {
    await render(
      <AiAccountView
        client={personal([own({ id: 'max', label: 'Max 20x', managed: true, signIn: 'expired' })])}
        id="max"
      />,
    );
    expect(await screen.findByText(/Ask your administrator to sign it in again/)).toBeOnTheScreen();
    expect(screen.queryByText('Sign in again')).toBeNull();
  });
});

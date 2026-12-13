import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn().mockResolvedValue(true) }));
import type { VerityClient } from '@verity/mobile';

import { Text } from 'react-native';
import { PersonalAiProviderBoundary } from '../components/settings/PersonalAiProviderBoundary';
import { AiAccountsView } from '../app/settings/ai-accounts';
import { AiAccountView } from '../app/settings/ai-accounts/account';
import { ConnectProviderView } from '../app/settings/ai-accounts/connect';
import { OpenCodeAccountView } from '../app/settings/ai-accounts/opencode';
import { mockPush, resetSettingsHarness } from './support/settingsHarness';

afterEach(() => {
  resetSettingsHarness();
  jest.useRealTimers();
  jest.clearAllMocks();
});

const login = (patch: Record<string, unknown> = {}) => ({
  sessionId: 'login-1',
  provider: 'codex',
  status: 'ready',
  verificationUri: 'https://auth.openai.com/codex/device',
  userCode: 'K7QF-2MXR',
  needsCode: false,
  configured: false,
  message: null,
  ...patch,
});

// The screen lists only the signed-in person's own accounts and connects the
// missing ones; it never shows or asks for anyone else's.
it('lists the person’s own accounts and connects the missing ones', async () => {
  const client = {
    listProviderConnections: jest.fn().mockResolvedValue({
      connections: [
        { id: 'c1', provider: 'claude', baseUrl: null, models: [], updatedAt: '2026-11-13' },
      ],
      usesInstanceLogins: false,
    }),
  } as unknown as VerityClient;
  await render(<AiAccountsView client={client} />);
  expect(await screen.findByLabelText('Claude, Personal, Connected')).toBeOnTheScreen();
  const [anotherClaude, codex, opencode] = screen.getAllByLabelText(/^Add(,|$)/);
  await fireEvent.press(codex!);
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/settings/ai-accounts/connect',
    params: { provider: 'codex' },
  });
  // Claude is connected already: its button adds another account, not a replacement.
  await fireEvent.press(anotherClaude!);
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/settings/ai-accounts/connect',
    params: { provider: 'claude', account: 'add' },
  });
  await fireEvent.press(opencode!);
  expect(mockPush).toHaveBeenCalledWith('/settings/ai-accounts/opencode');
});

// An older server keeps one account per provider and refuses a second; offering
// "Another account" there would only end in an error.
// The administrator's instance sign-in has no id on any server, so it says
// nothing about whether the server takes a second account.
it.each([false, true])(
  'offers no second account on a server that names no accounts (administrator: %s)',
  async (usesInstanceLogins) => {
    const client = {
      listProviderConnections: jest.fn().mockResolvedValue({
        connections: [{ provider: 'claude', baseUrl: null, models: [], updatedAt: '2026-11-13' }],
        usesInstanceLogins,
        namesAccounts: false,
      }),
    } as unknown as VerityClient;
    await render(<AiAccountsView client={client} />);
    expect(await screen.findByLabelText('Claude, Connected')).toBeOnTheScreen();
    expect(screen.queryByText('Add Claude account')).toBeNull();
  },
);

it('offers the administrator a second account beside the instance sign-in', async () => {
  const client = {
    listProviderConnections: jest.fn().mockResolvedValue({
      connections: [
        {
          provider: 'claude',
          baseUrl: null,
          models: [],
          updatedAt: '2026-11-13',
          label: null,
          managed: false,
          isDefault: true,
        },
      ],
      usesInstanceLogins: true,
      namesAccounts: true,
    }),
  } as unknown as VerityClient;
  await render(<AiAccountsView client={client} />);
  expect(await screen.findByText('Add Claude account')).toBeOnTheScreen();
  await fireEvent.press(screen.getAllByLabelText(/^Add(,|$)/)[0]!);
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/settings/ai-accounts/connect',
    params: { provider: 'claude', account: 'add' },
  });
});

const account = (patch: Record<string, unknown>) => ({
  provider: 'claude',
  baseUrl: null,
  models: [],
  updatedAt: '2026-11-13',
  label: null,
  managed: false,
  isDefault: false,
  ...patch,
});

// Several accounts of one provider must stay apart: the default marked, the
// managed ones named as such, and each opening its own page.
it('lists every account of a provider, marks the default and opens each', async () => {
  const client = {
    listProviderConnections: jest.fn().mockResolvedValue({
      connections: [
        account({ id: 'max', label: 'Max 20x', managed: true, isDefault: true }),
        account({ id: 'pro', label: 'Pro' }),
      ],
      usesInstanceLogins: false,
    }),
  } as unknown as VerityClient;
  await render(<AiAccountsView client={client} />);
  expect(await screen.findByLabelText('Max 20x, Managed, Default')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Pro, Personal, Connected'));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/settings/ai-accounts/account',
    params: { id: 'pro' },
  });
  expect(screen.getByText('Add Claude account')).toBeOnTheScreen();
});

it('shows the device code and finishes once the sign-in completes', async () => {
  jest.useFakeTimers();
  const done = jest.fn();
  const client = {
    startProviderConnectionLogin: jest.fn().mockResolvedValue(login()),
    getProviderConnectionLogin: jest
      .fn()
      .mockResolvedValue(login({ status: 'complete', configured: true })),
  } as unknown as VerityClient;
  await render(<ConnectProviderView client={client} provider="codex" onDone={done} />);
  expect(await screen.findByText('K7QF-2MXR')).toBeOnTheScreen();
  expect(client.startProviderConnectionLogin).toHaveBeenCalledWith('codex');
  await act(async () => {
    jest.advanceTimersByTime(2_100);
  });
  await waitFor(() => expect(done).toHaveBeenCalled());
});

it('labels the sign-in button with the host, not the whole authorization URL', async () => {
  const uri =
    'https://claude.com/cai/oauth/authorize?code=true&client_id=client&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&code_challenge=challenge&state=state';
  const client = {
    startProviderConnectionLogin: jest
      .fn()
      .mockResolvedValue(
        login({ provider: 'claude', verificationUri: uri, userCode: null, needsCode: true }),
      ),
    getProviderConnectionLogin: jest.fn(),
  } as unknown as VerityClient;
  await render(<ConnectProviderView client={client} provider="claude" onDone={jest.fn()} />);
  expect(await screen.findByLabelText('Open claude.com')).toBeOnTheScreen();
  expect(screen.queryByText(/code_challenge/)).toBeNull();
});

it('saves OpenCode only through the person’s own connection', async () => {
  const done = jest.fn();
  const client = {
    setOpenCodeConnection: jest.fn().mockResolvedValue({
      provider: 'opencode',
      baseUrl: 'https://llm.example/v1',
      models: ['m1'],
    }),
  } as unknown as VerityClient;
  await render(<OpenCodeAccountView client={client} onDone={done} />);
  await fireEvent.changeText(screen.getByLabelText(/^Provider address/), 'https://llm.example/v1 ');
  await fireEvent.changeText(screen.getByLabelText(/^API key/), 'sk-own');
  await fireEvent.press(screen.getByLabelText(/^Connect(,|$)/));
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(client.setOpenCodeConnection).toHaveBeenCalledWith({
    baseUrl: 'https://llm.example/v1',
    apiKey: 'sk-own',
  });
});

it('offers a new personal OpenCode account alongside existing and managed entries', async () => {
  const client = {
    listProviderConnections: jest.fn().mockResolvedValue({
      connections: [
        account({ provider: 'opencode', baseUrl: 'https://existing.example/v1' }),
        account({
          id: 'shared',
          provider: 'opencode',
          label: 'Shared',
          managed: true,
          shared: true,
        }),
      ],
      usesInstanceLogins: true,
      openCodeNamedAccounts: true,
    }),
  } as unknown as VerityClient;
  await render(<AiAccountsView client={client} />);
  expect(await screen.findByText('Add OpenCode account')).toBeOnTheScreen();
  await fireEvent.press(screen.getAllByLabelText('Add').at(-1)!);
  expect(mockPush).toHaveBeenLastCalledWith({
    pathname: '/settings/ai-accounts/opencode',
    params: { account: 'add' },
  });
});

// The instance provider moved to Managed AI accounts; AI Account lists accounts
// only, and the whole add row adds, not just its button.
it('offers named account creation without instance settings to a new instance owner', async () => {
  const client = {
    listProviderConnections: jest.fn().mockResolvedValue({
      connections: [],
      usesInstanceLogins: true,
      openCodeNamedAccounts: true,
    }),
  } as unknown as VerityClient;
  await render(<AiAccountsView client={client} />);
  await fireEvent.press(await screen.findByText('Add OpenCode account'));
  expect(mockPush).toHaveBeenLastCalledWith({
    pathname: '/settings/ai-accounts/opencode',
    params: { account: 'add' },
  });
  expect(screen.queryByText('Instance OpenCode settings')).toBeNull();
});

it('edits the named OpenCode entry while retaining its key', async () => {
  const done = jest.fn();
  const client = {
    setOpenCodeConnection: jest.fn().mockResolvedValue({ models: ['m1'] }),
  } as unknown as VerityClient;
  await render(
    <OpenCodeAccountView
      client={client}
      account="open-2"
      connection={{
        id: 'open-2',
        provider: 'opencode',
        baseUrl: 'https://llm.example/v1',
        label: 'Second',
        models: ['m1'],
        updatedAt: '2026-12-11',
        managed: false,
        shared: false,
        isDefault: false,
        signIn: 'ok',
      }}
      onDone={done}
    />,
  );
  await fireEvent.changeText(screen.getByLabelText(/^Name/), 'Renamed');
  await fireEvent.press(screen.getByLabelText('Save changes'));
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(client.setOpenCodeConnection).toHaveBeenCalledWith({
    account: 'open-2',
    label: 'Renamed',
    baseUrl: 'https://llm.example/v1',
  });
});

it('keeps the existing instance OpenCode as default while a named provider remains editable', async () => {
  const client = {
    listProviderConnections: jest.fn().mockResolvedValue({
      connections: [
        account({ provider: 'opencode', baseUrl: 'https://instance.example/v1', isDefault: true }),
        account({ id: 'named', provider: 'opencode', label: 'Named Gateway' }),
      ],
      usesInstanceLogins: true,
      openCodeNamedAccounts: true,
    }),
  } as unknown as VerityClient;
  await render(<AiAccountView client={client} id="named" />);
  expect(await screen.findByText('Named Gateway')).toBeOnTheScreen();
  expect(screen.queryByText('Default for OpenCode')).toBeNull();
  await fireEvent.press(screen.getByText('Change address and key'));
  expect(mockPush).toHaveBeenLastCalledWith({
    pathname: '/settings/ai-accounts/opencode',
    params: { account: 'named' },
  });
});

it('does not open the instance editor from a named account while named accounts are disabled', async () => {
  const client = {
    listProviderConnections: jest.fn().mockResolvedValue({
      connections: [account({ id: 'named', provider: 'opencode', label: 'Named Gateway' })],
      usesInstanceLogins: true,
      openCodeNamedAccounts: false,
    }),
  } as unknown as VerityClient;
  await render(<AiAccountView client={client} id="named" />);
  expect(await screen.findByText('Named Gateway')).toBeOnTheScreen();
  expect(screen.queryByText('Change address and key')).toBeNull();
});

it('opens the existing administrator controls without starting another login', async () => {
  const client = {
    listProviderConnections: jest.fn().mockResolvedValue({
      connections: ['claude', 'codex', 'opencode'].map((provider) => ({
        provider,
        baseUrl: null,
        models: [],
        updatedAt: '2026-11-16',
      })),
      usesInstanceLogins: true,
    }),
    startProviderConnectionLogin: jest.fn(),
  } as unknown as VerityClient;
  await render(<AiAccountsView client={client} />);
  await fireEvent.press(await screen.findByLabelText('Claude, Connected'));
  expect(mockPush).toHaveBeenCalledWith('/settings/ai-accounts/claude');
  expect(client.startProviderConnectionLogin).not.toHaveBeenCalled();
});

it('keeps members on personal accounts when opening a provider detail link', async () => {
  const client = {
    listProviderConnections: jest
      .fn()
      .mockResolvedValue({ connections: [], usesInstanceLogins: false }),
    getVeritySettings: jest.fn(),
  } as unknown as VerityClient;
  await render(
    <PersonalAiProviderBoundary client={client} provider="claude">
      <Text>Administrator controls</Text>
    </PersonalAiProviderBoundary>,
  );
  expect(await screen.findAllByLabelText(/^Add(,|$)/)).toHaveLength(3);
  expect(screen.queryByText('Administrator controls')).toBeNull();
  expect(client.getVeritySettings).not.toHaveBeenCalled();
});

it('shows a personal Claude login timeout and starts a fresh attempt on retry', async () => {
  jest.useFakeTimers();
  const starting = login({
    provider: 'claude',
    status: 'starting',
    verificationUri: null,
    userCode: null,
    needsCode: true,
  });
  const client = {
    startProviderConnectionLogin: jest.fn().mockResolvedValue(starting),
    getProviderConnectionLogin: jest.fn().mockResolvedValue({
      ...starting,
      status: 'failed',
      message: 'Login timed out. Start a new login and try again.',
    }),
  } as unknown as VerityClient;
  await render(<ConnectProviderView client={client} provider="claude" onDone={jest.fn()} />);
  await waitFor(() => expect(client.startProviderConnectionLogin).toHaveBeenCalledTimes(1));
  await act(async () => {
    jest.advanceTimersByTime(2100);
  });
  expect(
    await screen.findByText('Login timed out. Start a new login and try again.'),
  ).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText(/^Try again(,|$)/));
  await waitFor(() => expect(client.startProviderConnectionLogin).toHaveBeenCalledTimes(2));
  expect(client.startProviderConnectionLogin).toHaveBeenLastCalledWith('claude');
});

// Signing in again must renew that account; an ordinary start would add a
// second account or replace the default one instead.
it('signs in again the account it was opened for, and managed ones as the administrator', async () => {
  const providerAccounts = {
    startOwnLogin: jest.fn().mockResolvedValue(login()),
    startManagedLogin: jest.fn().mockResolvedValue(login()),
  };
  const client = {
    providerAccounts,
    startProviderConnectionLogin: jest.fn(),
    getProviderConnectionLogin: jest.fn().mockResolvedValue(login()),
  } as unknown as VerityClient;
  const { unmount } = await render(
    <ConnectProviderView
      client={client}
      provider="codex"
      target={{ connectionId: 'pro' }}
      onDone={jest.fn()}
    />,
  );
  await waitFor(() =>
    expect(providerAccounts.startOwnLogin).toHaveBeenCalledWith('codex', { connectionId: 'pro' }),
  );
  await unmount();
  await render(
    <ConnectProviderView client={client} provider="claude" managed onDone={jest.fn()} />,
  );
  await waitFor(() =>
    expect(providerAccounts.startManagedLogin).toHaveBeenCalledWith('claude', 'add'),
  );
  expect(client.startProviderConnectionLogin).not.toHaveBeenCalled();
  expect(providerAccounts.startOwnLogin).toHaveBeenCalledTimes(1);
});

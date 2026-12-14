import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
import type { VerityClient } from '@verity/mobile';

import { AiAccountsView } from '../app/settings/ai-accounts';
import { ManagedAiAccountsView } from '../app/settings/services/managed-ai-accounts';
import { SharedOpenCodeView } from '../app/settings/services/managed-ai-accounts/shared-opencode';
import { SharedOpenCodeUsageView } from '../app/settings/services/managed-ai-accounts/shared-opencode-usage';
import { EngineSwitcherSheet } from '../components/session/SessionSwitchers';
import { useSessionAccounts } from '../hooks/useSessionAccounts';
import { mockPush, resetSettingsHarness } from './support/settingsHarness';

// The shared OpenCode access (ADR 0023 §3b): the administrator shares one
// provider key; members see it as a managed account, labelled like Claude and Codex.

afterEach(() => {
  resetSettingsHarness();
  jest.clearAllMocks();
});

const people = [
  { id: 'alex', name: 'Alex Morgan', isViewer: true, instanceOwner: true },
  { id: 'sam', name: 'Sam Rivera' },
  { id: 'kim', name: null },
];
const MODELS = ['openrouter/deepseek-v3.2', 'openrouter/gemini-3-flash'];
const access = (patch: Record<string, unknown> = {}) => ({
  id: 'shared-1',
  label: null,
  baseUrl: 'https://openrouter.ai/api/v1',
  models: MODELS,
  catalogModels: MODELS,
  disabledModels: [],
  allMembers: false,
  grantees: ['alex', 'sam'],
  updatedAt: '2026-12-05T10:00:00.000Z',
  ...patch,
});
const sharedConnection = {
  id: 'shared-1',
  provider: 'opencode',
  baseUrl: 'https://openrouter.ai/api/v1',
  models: ['openrouter/deepseek-v3.2'],
  updatedAt: '2026-12-05',
  label: null,
  managed: true,
  shared: true,
  isDefault: true,
  signIn: 'ok',
};

describe('the administrator', () => {
  it('lists the shared access last, after the accounts given to one person', async () => {
    const client = {
      providerAccounts: {
        listManaged: jest.fn().mockResolvedValue({ accounts: [], people }),
        getSharedOpenCode: jest.fn().mockResolvedValue({ access: access(), people }),
      },
    } as unknown as VerityClient;
    await render(<ManagedAiAccountsView client={client} />);
    await fireEvent.press(await screen.findByLabelText('OpenCode, 2 members · 2 models'));
    expect(mockPush).toHaveBeenCalledWith('/settings/services/managed-ai-accounts/shared-opencode');
    // All members counts everyone it can serve, not the people granted one by one.
    (client.providerAccounts.getSharedOpenCode as jest.Mock).mockResolvedValue({
      access: access({ allMembers: true }),
      people,
    });
    await render(<ManagedAiAccountsView client={client} />);
    expect(await screen.findByLabelText('OpenCode, 3 members · 2 models')).toBeOnTheScreen();
  });

  it('offers to share OpenCode when nothing is shared yet', async () => {
    const client = {
      providerAccounts: {
        listManaged: jest.fn().mockResolvedValue({ accounts: [], people }),
        getSharedOpenCode: jest.fn().mockResolvedValue({ access: null, people }),
      },
    } as unknown as VerityClient;
    await render(<ManagedAiAccountsView client={client} />);
    await waitFor(() => expect(client.providerAccounts.getSharedOpenCode).toHaveBeenCalled());
    expect(screen.queryByText('Shared')).toBeNull();
    await fireEvent.press(screen.getByText('Add account'));
    const [, , openCode] = await screen.findAllByRole('button', {
      name: /^(Claude|Codex|OpenCode),/,
    });
    expect(openCode).toBeDefined();
    await fireEvent.press(openCode!);
    expect(mockPush).toHaveBeenCalledWith('/settings/services/managed-ai-accounts/shared-opencode');
  });

  it('shares a new key, then grants and revokes people one by one', async () => {
    const api = {
      getSharedOpenCode: jest.fn().mockResolvedValue({ access: null, people }),
      saveSharedOpenCode: jest.fn().mockResolvedValue({ models: [] }),
      setSharedOpenCodeGrant: jest.fn().mockResolvedValue(undefined),
      setSharedOpenCodeAllMembers: jest.fn().mockResolvedValue(undefined),
    };
    await render(
      <SharedOpenCodeView client={{ providerAccounts: api } as unknown as VerityClient} />,
    );
    await fireEvent.changeText(
      await screen.findByLabelText('Provider address'),
      'https://openrouter.ai/api/v1',
    );
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-or');
    api.getSharedOpenCode.mockResolvedValue({ access: access(), people });
    await fireEvent.press(screen.getByText('Share'));
    await waitFor(() =>
      expect(api.saveSharedOpenCode).toHaveBeenCalledWith({
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or',
        label: null,
      }),
    );
    // Once shared, the same screen goes on with the provider's models.
    expect(await screen.findByText('2 of 2 enabled')).toBeOnTheScreen();
    expect(screen.getByLabelText('openrouter/deepseek-v3.2')).toBeOnTheScreen();
    expect(screen.getByText('Alex Morgan, Sam Rivera')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Selected members'));
    expect(await screen.findByText('Alex Morgan (you)')).toBeOnTheScreen();
    expect(screen.getByText('Instance owner')).toBeOnTheScreen();
    await fireEvent.press(await screen.findByLabelText('Sam Rivera'));
    await waitFor(() => expect(api.setSharedOpenCodeGrant).toHaveBeenCalledWith('sam', false));
    await fireEvent.press(screen.getByLabelText('Unnamed member'));
    await waitFor(() => expect(api.setSharedOpenCodeGrant).toHaveBeenCalledWith('kim', true));
    await fireEvent.press(screen.getByLabelText('All members'));
    await waitFor(() => expect(api.setSharedOpenCodeAllMembers).toHaveBeenCalledWith(true));
  });

  it('keeps the stored key when the address changes without a new one', async () => {
    const api = {
      getSharedOpenCode: jest.fn().mockResolvedValue({ access: access(), people }),
      saveSharedOpenCode: jest.fn().mockResolvedValue({ models: [] }),
    };
    await render(
      <SharedOpenCodeView client={{ providerAccounts: api } as unknown as VerityClient} />,
    );
    await fireEvent.changeText(
      await screen.findByDisplayValue('https://openrouter.ai/api/v1'),
      'https://openrouter.ai/api/v2',
    );
    await fireEvent.press(screen.getByText('Check and save'));
    await waitFor(() =>
      expect(api.saveSharedOpenCode).toHaveBeenCalledWith({
        baseUrl: 'https://openrouter.ai/api/v2',
        label: null,
      }),
    );
  });

  // The stored key is never sent to another host: a new host needs its key.
  it('asks for the key again when the address moves to another host', async () => {
    const api = {
      getSharedOpenCode: jest.fn().mockResolvedValue({ access: access(), people }),
      saveSharedOpenCode: jest.fn().mockResolvedValue({ models: [] }),
    };
    await render(
      <SharedOpenCodeView client={{ providerAccounts: api } as unknown as VerityClient} />,
    );
    await fireEvent.changeText(
      await screen.findByDisplayValue('https://openrouter.ai/api/v1'),
      'https://other.example/v1',
    );
    expect(screen.queryByPlaceholderText('Leave blank to keep it')).toBeNull();
    await fireEvent.press(screen.getByText('Check and save'));
    expect(api.saveSharedOpenCode).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-other');
    await fireEvent.press(screen.getByText('Check and save'));
    await waitFor(() =>
      expect(api.saveSharedOpenCode).toHaveBeenCalledWith({
        baseUrl: 'https://other.example/v1',
        apiKey: 'sk-other',
        label: null,
      }),
    );
  });

  it('chooses the models members may use, one by one or all at once', async () => {
    const api = {
      getSharedOpenCode: jest.fn().mockResolvedValue({ access: access(), people }),
      setSharedOpenCodeModels: jest.fn().mockResolvedValue(undefined),
    };
    await render(
      <SharedOpenCodeView client={{ providerAccounts: api } as unknown as VerityClient} />,
    );
    const [first, second] = access().models as string[];
    api.getSharedOpenCode.mockResolvedValue({
      access: access({ models: [first], catalogModels: [first, second], disabledModels: [second] }),
      people,
    });
    await fireEvent.press(await screen.findByLabelText(second!));
    await waitFor(() => expect(api.setSharedOpenCodeModels).toHaveBeenCalledWith([second]));
    expect(await screen.findByText('1 of 2 enabled')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Enable all models'));
    await waitFor(() => expect(api.setSharedOpenCodeModels).toHaveBeenLastCalledWith([]));
  });

  // An older server has no model choice: its toggles would move and then fail.
  it('lists the models without switches on a server that cannot choose them', async () => {
    const { catalogModels: _catalog, disabledModels: _disabled, ...older } = access();
    const api = {
      getSharedOpenCode: jest.fn().mockResolvedValue({ access: older, people }),
    };
    await render(
      <SharedOpenCodeView client={{ providerAccounts: api } as unknown as VerityClient} />,
    );
    expect(await screen.findByText('openrouter/deepseek-v3.2')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Enable all models')).toBeNull();
    expect(screen.queryByLabelText('Disable all models')).toBeNull();
  });

  it('lists the older instance provider only while it is set up', async () => {
    const instance = {
      provider: 'opencode',
      baseUrl: 'https://api.example/v1',
      models: ['one', 'two'],
      updatedAt: '2026-12-05',
    };
    const client = {
      providerAccounts: {
        listManaged: jest.fn().mockResolvedValue({ accounts: [], people }),
        getSharedOpenCode: jest.fn().mockResolvedValue({ access: null, people }),
      },
      listProviderConnections: jest
        .fn()
        .mockResolvedValue({ connections: [instance], usesInstanceLogins: true }),
    } as unknown as VerityClient;
    await render(<ManagedAiAccountsView client={client} />);
    await fireEvent.press(
      await screen.findByLabelText(
        'OpenCode · Instance, Older setup for the whole server · 2 models',
      ),
    );
    expect(mockPush).toHaveBeenCalledWith('/settings/ai-accounts/opencode');
    (client.listProviderConnections as jest.Mock).mockResolvedValue({
      connections: [],
      usesInstanceLogins: true,
    });
    await render(<ManagedAiAccountsView client={client} />);
    await waitFor(() => expect(client.listProviderConnections).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Instance')).toBeNull();
  });

  it('reads tokens per person and model, for 7 or 30 days', async () => {
    const usage = (days: number) => ({
      days,
      tokens: 1_240_000,
      people: [
        {
          id: 'alex',
          name: 'Alex Morgan',
          tokens: 840_000,
          turns: 4,
          models: [
            {
              model: 'openrouter/deepseek-v3.2',
              tokens: 600_000,
              inputTokens: 1,
              outputTokens: 1,
              turns: 3,
            },
            {
              model: 'openrouter/gemini-3-flash',
              tokens: 240_000,
              inputTokens: 1,
              outputTokens: 1,
              turns: 1,
            },
          ],
        },
      ],
    });
    const api = { sharedOpenCodeUsage: jest.fn(async (days: number) => usage(days)) };
    await render(
      <SharedOpenCodeUsageView client={{ providerAccounts: api } as unknown as VerityClient} />,
    );
    expect(await screen.findByText('1,240,000')).toBeOnTheScreen();
    expect(screen.getByText('Alex Morgan · 840,000 tokens')).toBeOnTheScreen();
    expect(screen.getByText('600,000')).toBeOnTheScreen();
    expect(api.sharedOpenCodeUsage).toHaveBeenLastCalledWith(7);
    await fireEvent.press(screen.getByText('30 days'));
    await waitFor(() => expect(api.sharedOpenCodeUsage).toHaveBeenLastCalledWith(30));
  });
});

describe('a member', () => {
  it('sees the shared access as Managed and can add a provider of their own', async () => {
    const client = {
      listProviderConnections: jest.fn().mockResolvedValue({
        connections: [
          { id: 'c1', provider: 'claude', baseUrl: null, models: [], updatedAt: '2026-11-13' },
          sharedConnection,
        ],
        usesInstanceLogins: false,
      }),
    } as unknown as VerityClient;
    await render(<AiAccountsView client={client} />);
    expect(await screen.findByLabelText('Claude, Personal, Connected')).toBeOnTheScreen();
    expect(screen.getByLabelText('openrouter.ai, Managed · 1 model, Connected')).toBeOnTheScreen();
    await fireEvent.press(screen.getAllByLabelText('Add').at(-1)!);
    expect(mockPush).toHaveBeenCalledWith('/settings/ai-accounts/opencode');
  });

  it('reads whose OpenCode it is beside its heading in the model picker', async () => {
    const client = {
      listProviderConnections: jest.fn().mockResolvedValue({
        connections: [
          {
            id: 'c1',
            provider: 'claude',
            baseUrl: null,
            models: [],
            updatedAt: '2026-11-13',
            label: null,
            managed: false,
            isDefault: true,
          },
          sharedConnection,
        ],
        usesInstanceLogins: false,
      }),
      listProviderLimits: jest.fn().mockResolvedValue([]),
    } as unknown as VerityClient;
    const { result } = await renderHook(() =>
      useSessionAccounts({
        client,
        model: 'verity/openrouter/deepseek-v3.2',
        chosen: undefined,
        refresh: true,
        notice: null,
        switchModel: jest.fn(),
      }),
    );
    await waitFor(() => expect(result.current.picker).toBeDefined());
    const models = ['claude-sonnet-5-5', 'codex/gpt-5', 'openrouter/deepseek-v3.2'];
    await render(
      <EngineSwitcherSheet
        loading={false}
        error={undefined}
        models={models}
        modelOrder={models}
        moreModels={[]}
        selected={models[2]}
        busy={false}
        rateLimitNotice={null}
        accounts={result.current.picker}
        onPick={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    // Claude and Codex first, OpenCode last.
    const headings = screen
      .getAllByText(/^(Claude|Codex|OpenCode)( ·|$)/)
      .map((node) => node.props.children);
    expect(headings).toEqual(['Claude', 'Codex', 'OpenCode · openrouter.ai · Managed']);
  });
});

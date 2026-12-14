import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
import type { VerityClient } from '@verity/mobile';

import { AiAccountView } from '../app/settings/ai-accounts/account';
import OpenCodeAccountScreen, { OpenCodeAccountView } from '../app/settings/ai-accounts/opencode';
import {
  mockCreateVerityClient,
  mockReplace,
  resetSettingsHarness,
  setSearchParams,
} from './support/settingsHarness';

// A person's own OpenCode providers and the shared one read the same: what the
// connection is for, and which of the provider's models their sessions offer.

afterEach(() => {
  resetSettingsHarness();
  jest.clearAllMocks();
});

const own = (patch: Record<string, unknown> = {}) => ({
  id: 'own-1',
  provider: 'opencode',
  baseUrl: 'https://api.deepinfra.com/v1/openai',
  label: 'DeepInfra',
  models: ['deepseek-v3.2'],
  catalogModels: ['deepseek-v3.2', 'gpt-oss-120b'],
  disabledModels: ['gpt-oss-120b'],
  updatedAt: '2026-12-12',
  managed: false,
  shared: false,
  isDefault: true,
  signIn: 'ok',
  ...patch,
});

const listing = (connections: unknown[]) => ({
  connections,
  usesInstanceLogins: false,
  openCodeNamedAccounts: true,
});

it('connects a provider and opens it to choose its models', async () => {
  const client = {
    setOpenCodeConnection: jest
      .fn()
      .mockResolvedValue({ provider: 'opencode', baseUrl: 'x', models: ['m'], id: 'own-2' }),
  } as unknown as VerityClient;
  await render(<OpenCodeAccountView client={client} account="add" />);
  // Every field says what it is for before anything is typed.
  expect(screen.getByText(/OpenAI-compatible API/)).toBeOnTheScreen();
  // The hint under a field is read with the field itself.
  expect(screen.getByLabelText('API key').props.accessibilityHint).toMatch(/never shown again/);
  expect(screen.getByText('Loaded after connecting')).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText('Name'), 'DeepInfra');
  await fireEvent.changeText(screen.getByLabelText('Provider address'), 'https://llm.example/v1');
  await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-1');
  await fireEvent.press(screen.getByLabelText('Connect'));
  await waitFor(() =>
    expect(mockReplace).toHaveBeenCalledWith({
      pathname: '/settings/ai-accounts/account',
      params: { id: 'own-2' },
    }),
  );
  expect(client.setOpenCodeConnection).toHaveBeenCalledWith({
    baseUrl: 'https://llm.example/v1',
    apiKey: 'sk-1',
    account: 'add',
    label: 'DeepInfra',
  });
});

it('switches models of an own provider on and off, and keeps its key on a rename', async () => {
  let current = own();
  const client = {
    listProviderConnections: jest.fn(async () => listing([current])),
    providerAccounts: {
      setOwnOpenCodeModels: jest.fn(async (_id: string, disabled: string[]) => {
        current = own({
          disabledModels: disabled,
          models: current.catalogModels.filter((model) => !disabled.includes(model)),
        });
      }),
    },
    setOpenCodeConnection: jest.fn().mockResolvedValue({ models: [] }),
  } as unknown as VerityClient;
  await render(<AiAccountView client={client} id="own-1" />);
  expect(await screen.findByText('1 of 2 enabled')).toBeOnTheScreen();
  // A routed-looking id keeps its full name; a bare one gets a readable title.
  expect(screen.getByLabelText('Gpt Oss 120b').props.accessibilityState.checked).toBe(false);
  await fireEvent.press(screen.getByLabelText('Gpt Oss 120b'));
  await waitFor(() =>
    expect(client.providerAccounts.setOwnOpenCodeModels).toHaveBeenCalledWith('own-1', []),
  );
  expect(await screen.findByText('2 of 2 enabled')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Disable all models'));
  await waitFor(() =>
    expect(client.providerAccounts.setOwnOpenCodeModels).toHaveBeenLastCalledWith('own-1', [
      'deepseek-v3.2',
      'gpt-oss-120b',
    ]),
  );

  // Nothing changed yet: there is nothing to check.
  expect(screen.getByLabelText('Check and save').props.accessibilityState.disabled).toBe(true);
  await fireEvent.changeText(screen.getByLabelText('Name'), 'DeepInfra Pro');
  await fireEvent.press(screen.getByLabelText('Check and save'));
  await waitFor(() =>
    expect(client.setOpenCodeConnection).toHaveBeenCalledWith({
      baseUrl: 'https://api.deepinfra.com/v1/openai',
      account: 'own-1',
      label: 'DeepInfra Pro',
    }),
  );
});

it('shows a member the shared provider’s enabled models and nothing to change', async () => {
  const client = {
    listProviderConnections: jest.fn().mockResolvedValue(
      listing([
        {
          id: 'shared-1',
          provider: 'opencode',
          baseUrl: 'https://api.experientiallabs.ai',
          label: 'Experiential Labs',
          models: ['openrouter/deepseek-v3.2'],
          updatedAt: '2026-12-12',
          managed: true,
          shared: true,
          isDefault: true,
          signIn: 'ok',
        },
      ]),
    ),
  } as unknown as VerityClient;
  await render(<AiAccountView client={client} id="shared-1" />);
  expect(await screen.findByText('openrouter/deepseek-v3.2')).toBeOnTheScreen();
  expect(screen.queryAllByRole('switch')).toHaveLength(0);
  expect(screen.queryByLabelText('API key')).toBeNull();
  expect(screen.queryByText('Remove account')).toBeNull();
});

// Each save sends the whole choice; two in flight could land out of order and
// leave the older one stored. The second waits and carries the latest choice.
it('saves quick successive switches one after another, ending on the latest', async () => {
  let release: () => void = () => undefined;
  const sent: string[][] = [];
  const client = {
    listProviderConnections: jest.fn(async () => listing([own({ disabledModels: [] })])),
    providerAccounts: {
      setOwnOpenCodeModels: jest.fn(async (_id: string, disabled: string[]) => {
        sent.push(disabled);
        if (sent.length === 1) await new Promise<void>((resolve) => (release = resolve));
      }),
    },
  } as unknown as VerityClient;
  await render(<AiAccountView client={client} id="own-1" />);
  await fireEvent.press(await screen.findByLabelText('Gpt Oss 120b'));
  await fireEvent.press(screen.getByLabelText('Deepseek V3.2'));
  await fireEvent.press(screen.getByLabelText('Gpt Oss 120b'));
  expect(sent).toEqual([['gpt-oss-120b']]);
  release();
  await waitFor(() => expect(sent).toEqual([['gpt-oss-120b'], ['deepseek-v3.2']]));
});

// An older server sends no catalog: its accounts keep the address-and-key form
// instead of being sent back and forth between two screens.
it('keeps the edit form for an account from a server without model choice', async () => {
  const { catalogModels: _catalog, disabledModels: _disabled, ...older } = own();
  const client = {
    listProviderConnections: jest.fn().mockResolvedValue(listing([older])),
  } as unknown as VerityClient;
  mockCreateVerityClient.mockReturnValue(client);
  setSearchParams({ account: 'own-1' });
  await render(<OpenCodeAccountScreen />);
  expect(await screen.findByDisplayValue('https://api.deepinfra.com/v1/openai')).toBeOnTheScreen();
  expect(screen.getByLabelText('Save changes')).toBeOnTheScreen();
  expect(mockReplace).not.toHaveBeenCalled();
});

// Without named accounts the server refuses an account id and a name, so the
// in-place editor that sends both must not appear.
it('keeps the in-place editor away from servers without named OpenCode accounts', async () => {
  const client = {
    listProviderConnections: jest
      .fn()
      .mockResolvedValue({ ...listing([own()]), openCodeNamedAccounts: false }),
  } as unknown as VerityClient;
  await render(<AiAccountView client={client} id="own-1" />);
  expect(await screen.findByText('DeepInfra')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Check and save')).toBeNull();
  expect(screen.queryByLabelText('Name')).toBeNull();
});

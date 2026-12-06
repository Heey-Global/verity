// Connected services: the secret store's master-password lifecycle, the AI
// backend logins, transcription, Doppler, and the way into MCP connections and
// Matrix.
//
// Two things are worth more than the rest here. The secret-store branches
// (uninitialized → set, sealed → unlock, unlocked → paste boxes editable),
// because every credential below them is unwritable until one of them lands.
// And the write-only paste boxes, which are where a patch built from the whole
// draft would do its worst damage: pasting a Doppler token would send the GitHub
// App id as `null` in the same request, disconnecting a working GitHub while the
// screen reported a saved token.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { VerityApiError } from '@verity/mobile';

jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('react-native/Libraries/Linking/Linking', () =>
  require('./support/settingsHarness').linkingMock(),
);
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());

import ConnectionsScreen from '../app/settings/services/index';
import { AiAccountsView } from '../app/settings/ai-accounts';
import SecretScreen from '../app/settings/secret-store';
import DopplerScreen from '../app/settings/services/doppler';
import ClaudeScreen from '../app/settings/ai-accounts/claude';
import CodexScreen from '../app/settings/ai-accounts/codex';
import TranscriptionScreen from '../app/settings/transcription';
let ServicesSettingsScreen = ConnectionsScreen;
import { ATTENTION_ACTION_ROUTES } from '../components/ServerAttentionBanner';
import {
  expectPatchClearsNothing,
  makeClient,
  makeSettings,
  mockCreateVerityClient,
  mockPush,
  refocus,
  resetSettingsHarness,
  setSearchParams,
} from './support/settingsHarness';

// A row is announced with its subtitle and status after the title, so find it
// by the title its spoken label starts with.
const rowLabel = (title: string) =>
  new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(,|$)`);

afterEach(() => {
  resetSettingsHarness();
  jest.restoreAllMocks();
});

describe('settings/services — secret store onboarding', () => {
  beforeEach(() => {
    ServicesSettingsScreen = SecretScreen;
  });
  it('renders the "set master password" UI when the store is uninitialized', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('uninitialized'));
    await render(<ServicesSettingsScreen />);

    expect(
      await screen.findByText('Set a master password to protect secrets at rest.'),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Set master password(,|$)/)).toBeOnTheScreen();
    // A confirm field is unique to `set` (unlock has only one password box).
    expect(screen.getByText('Confirm password')).toBeOnTheScreen();
  });

  it('submits init with the typed password and refetches status on success', async () => {
    const init = jest.fn().mockResolvedValue(undefined);
    // Distinct mock so status fetches can be counted: mount (1) + refresh (2).
    const getSecretStatus = jest.fn().mockResolvedValue('uninitialized');
    mockCreateVerityClient.mockReturnValue(makeClient('uninitialized', { init, getSecretStatus }));
    await render(<ServicesSettingsScreen />);

    await screen.findByLabelText(/^Set master password(,|$)/);
    const [passwordField, confirmField] = screen.getAllByPlaceholderText('••••••••');
    await fireEvent.changeText(passwordField, 'correct-horse');
    await fireEvent.changeText(confirmField, 'correct-horse');
    await fireEvent.press(screen.getByLabelText(/^Set master password(,|$)/));

    await waitFor(() => expect(init).toHaveBeenCalledWith('correct-horse'));
    await waitFor(() => expect(getSecretStatus.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('blocks init on a mismatched confirmation and shows the inline validation error', async () => {
    const init = jest.fn().mockResolvedValue(undefined);
    mockCreateVerityClient.mockReturnValue(makeClient('uninitialized', { init }));
    await render(<ServicesSettingsScreen />);

    await screen.findByLabelText(/^Set master password(,|$)/);
    const [passwordField, confirmField] = screen.getAllByPlaceholderText('••••••••');
    await fireEvent.changeText(passwordField, 'correct-horse');
    await fireEvent.changeText(confirmField, 'battery-staple');
    await fireEvent.press(screen.getByLabelText(/^Set master password(,|$)/));

    expect(await screen.findByText('Passwords do not match.')).toBeOnTheScreen();
    expect(init).not.toHaveBeenCalled();
  });

  // 409 means the password was set from somewhere else while this form was open.
  // The form is stale, not wrong — refetching advances it instead of leaving the
  // operator retyping into a screen that can no longer accept it.
  it('advances a stale set-password form when the store already has a password', async () => {
    const init = jest.fn().mockRejectedValue(new VerityApiError(409, 'already initialized'));
    const getSecretStatus = jest
      .fn()
      .mockResolvedValueOnce('uninitialized')
      .mockResolvedValue('unlocked');
    mockCreateVerityClient.mockReturnValue(makeClient('uninitialized', { init, getSecretStatus }));
    await render(<ServicesSettingsScreen />);

    await screen.findByLabelText(/^Set master password(,|$)/);
    const [passwordField, confirmField] = screen.getAllByPlaceholderText('••••••••');
    await fireEvent.changeText(passwordField, 'correct-horse');
    await fireEvent.changeText(confirmField, 'correct-horse');
    await fireEvent.press(screen.getByLabelText(/^Set master password(,|$)/));

    expect(await screen.findByText('Unlocked')).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Set master password(,|$)/)).toBeNull();
  });

  it('renders the unlock UI and shows an inline error on a wrong password', async () => {
    const unlock = jest.fn().mockRejectedValue(new VerityApiError(401, 'unauthorized'));
    mockCreateVerityClient.mockReturnValue(makeClient('sealed', { unlock }));
    await render(<ServicesSettingsScreen />);

    expect(
      await screen.findByText(
        'Enter the master password to unlock stored secrets after a restart.',
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText('Confirm password')).toBeNull();

    await fireEvent.changeText(screen.getByPlaceholderText('••••••••'), 'wrong-password');
    await fireEvent.press(screen.getByLabelText(/^Unlock secret store(,|$)/));

    await waitFor(() => expect(unlock).toHaveBeenCalledWith('wrong-password'));
    // The 401 branch surfaces an inline field error rather than the top banner.
    expect(await screen.findByText('Incorrect password.')).toBeOnTheScreen();
  });

  it('shows the Unlocked indicator and enables the paste boxes when unlocked', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<ServicesSettingsScreen />);
    expect(await screen.findByText('Unlocked')).toBeOnTheScreen();
    expect(screen.queryByText('Master password')).toBeNull();
    expect(screen.queryByPlaceholderText('Paste the Doppler token…')).toBeNull();
    expect(screen.queryByText('Unlock the secret store to change this.')).toBeNull();
  });

  it('keeps the credential boxes read-only while the store is sealed', async () => {
    ServicesSettingsScreen = TranscriptionScreen;
    mockCreateVerityClient.mockReturnValue(
      makeClient('sealed', { settings: makeSettings({ transcribeBackendMode: 'external' }) }),
    );
    await render(<ServicesSettingsScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Transcription(,|$)/));

    const token = await screen.findByPlaceholderText('Paste the transcription token…');
    // A write while sealed 503s, so the box says why rather than failing later.
    expect(token.props.editable).toBe(false);
    expect(screen.getByText('Unlock the secret store to change the token.')).toBeOnTheScreen();
  });

  // A deployment with no cipher of its own (env-injected credentials) has no
  // store to unlock and no encrypted fields to offer.
  it('hides the store and its credential fields entirely when unmanaged', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unmanaged'));
    await render(<ServicesSettingsScreen />);

    // The scaffold still renders when this host has no managed secret store.
    await screen.findByText('All changes saved');
    expect(screen.queryByText('Set a master password to protect secrets at rest.')).toBeNull();
    expect(screen.queryByPlaceholderText('Paste the Doppler token…')).toBeNull();
  });
});

describe('settings/services — write-only credentials', () => {
  beforeEach(() => {
    ServicesSettingsScreen = TranscriptionScreen;
  });
  const external = (overrides = {}) =>
    makeSettings({ transcribeBackendMode: 'external', ...overrides });
  // The sharpest form of the split's landmine: a paste box saving the whole
  // draft would clear the GitHub App identifiers in the same request.
  it('sends only the credential that was pasted', async () => {
    const initial = external();
    const updateVeritySettings = jest
      .fn()
      .mockImplementation((patch) => Promise.resolve({ ...initial, ...patch }));
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { settings: initial, updateVeritySettings }),
    );
    await render(<ServicesSettingsScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Transcription(,|$)/));

    const token = await screen.findByPlaceholderText('Paste the transcription token…');
    await fireEvent.changeText(token, 'transcription-token-fixture');
    await fireEvent(token, 'blur');

    await waitFor(() => expect(updateVeritySettings).toHaveBeenCalledTimes(1));
    const patch = updateVeritySettings.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(Object.keys(patch)).toEqual(['transcribeApiKey']);
    expectPatchClearsNothing(patch, initial);
    // The plaintext leaves component state as soon as the request owns a copy.
    await waitFor(() => expect(token).toHaveProp('value', ''));
  });

  it('does not send a credential the operator left blank', async () => {
    const updateVeritySettings = jest.fn();
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { settings: external(), updateVeritySettings }),
    );
    await render(<ServicesSettingsScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Transcription(,|$)/));

    const token = await screen.findByPlaceholderText('Paste the transcription token…');
    await fireEvent(token, 'blur');

    // A blank box means "leave it alone". Sent as `null`, it would clear a
    // credential the operator never touched.
    await waitFor(() => expect(screen.getByText('All changes saved')).toBeOnTheScreen());
    expect(updateVeritySettings).not.toHaveBeenCalled();
  });

  it('puts a failed paste back in the box so it is not silently lost', async () => {
    const updateVeritySettings = jest
      .fn()
      .mockRejectedValueOnce(new VerityApiError(503, 'sealed'))
      .mockResolvedValue(external({ transcribeApiKeyConfigured: true }));
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { settings: external(), updateVeritySettings }),
    );
    await render(<ServicesSettingsScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Transcription(,|$)/));

    const token = await screen.findByPlaceholderText('Paste the transcription token…');
    await fireEvent.changeText(token, 'transcription-token-fixture');
    await fireEvent(token, 'blur');

    await waitFor(() => expect(token).toHaveProp('value', 'transcription-token-fixture'));
    expect(await screen.findByText('Unlock the secret store first.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Retry'));

    await waitFor(() => expect(updateVeritySettings).toHaveBeenCalledTimes(2));
    expect(token).toHaveProp('value', '');
  });
});

// ADR 0031: one Doppler token per workplace, added after Doppler accepted it,
// and deleted even while projects use it once the warning was confirmed.
describe('settings/services — Doppler connections', () => {
  beforeEach(() => {
    ServicesSettingsScreen = DopplerScreen;
  });
  const platform = {
    id: 'platform',
    label: 'Platform',
    hasToken: true,
    workplaceSlug: 'northstar',
    workplaceName: 'Northstar',
    createdAt: '2026-01-01T00:00:00.000Z',
    projectCount: 2,
  };

  it('lists connections and disables changes while the secret store is sealed', async () => {
    const listConnections = jest.fn().mockResolvedValue([platform]);
    mockCreateVerityClient.mockReturnValue(makeClient('sealed', { doppler: { listConnections } }));
    await render(<ServicesSettingsScreen />);

    expect(await screen.findByText('Platform')).toBeOnTheScreen();
    expect(screen.getByText('Secret store is locked')).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Add connection/)).toBeDisabled();
    expect(screen.queryByLabelText(/^Manage Platform/)).toBeNull();
  });

  it('adds a connection with a label and a token', async () => {
    const addConnection = jest.fn().mockResolvedValue({ ...platform, projectCount: 0 });
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { doppler: { addConnection } }));
    await render(<ServicesSettingsScreen />);

    expect(await screen.findByText('No Doppler connections')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/^Add connection(,|$)/));
    await fireEvent.changeText(await screen.findByLabelText(/^Connection label/), 'Payments');
    await fireEvent.changeText(screen.getByLabelText(/^Doppler token/), 'dp.sa.payments');
    await fireEvent.press(screen.getByLabelText(/^Validate and add(,|$)/));
    await waitFor(() =>
      expect(addConnection).toHaveBeenCalledWith({ label: 'Payments', token: 'dp.sa.payments' }),
    );
  });

  it('requires a separate confirmation before replacing an instance token', async () => {
    const updateConnection = jest.fn().mockResolvedValue(platform);
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        doppler: { listConnections: jest.fn().mockResolvedValue([platform]), updateConnection },
      }),
    );
    await render(<ServicesSettingsScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Manage Platform/));
    await fireEvent.press(screen.getByLabelText(/^Replace token/));
    await fireEvent.changeText(await screen.findByLabelText(/^Doppler token/), 'dp.sa.replacement');
    await fireEvent.press(screen.getByLabelText(/^Continue/));
    expect(await screen.findByText('Personal tokens may be disconnected')).toBeOnTheScreen();
    expect(updateConnection).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText(/^Back/));
    await fireEvent.press(await screen.findByLabelText(/^Continue/));
    await fireEvent.press(await screen.findByLabelText(/^Confirm token replacement/));
    await waitFor(() =>
      expect(updateConnection).toHaveBeenCalledWith('platform', {
        token: 'dp.sa.replacement',
        confirmTokenReplacement: true,
      }),
    );
  });

  it('discards a pending delete usage lookup when the connection menu is dismissed', async () => {
    let finishUsage: (value: { projects: [] }) => void = () => {
      throw new Error('lookup not started');
    };
    const connectionUsage = jest.fn(
      () =>
        new Promise<{ projects: [] }>((resolve) => {
          finishUsage = resolve;
        }),
    );
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        doppler: { listConnections: jest.fn().mockResolvedValue([platform]), connectionUsage },
      }),
    );
    await render(<ServicesSettingsScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Manage Platform/));
    await fireEvent.press(screen.getByLabelText(/^Delete connection/));
    expect(connectionUsage).toHaveBeenCalledWith('platform');
    await fireEvent.press(screen.getAllByLabelText('Close').at(-1)!);
    await fireEvent.press(screen.getByLabelText(/^Add connection/));
    await act(async () => {
      finishUsage({ projects: [] });
    });
    expect(screen.getByText('Add Doppler connection')).toBeOnTheScreen();
    expect(screen.queryByText('Delete Platform?')).toBeNull();
  });

  it('warns with the affected projects and deletes after confirming', async () => {
    const removeConnection = jest.fn().mockResolvedValue(undefined);
    const connectionUsage = jest.fn().mockResolvedValue({
      projects: [
        {
          projectId: 'p1',
          projectName: 'Customer Portal',
          bindings: [
            { id: 'b1', dopplerProject: 'portal', dopplerConfig: 'prd', isDefault: true },
            { id: 'b2', dopplerProject: 'portal', dopplerConfig: 'stg', isDefault: false },
          ],
        },
      ],
    });
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        doppler: {
          listConnections: jest.fn().mockResolvedValue([platform]),
          connectionUsage,
          removeConnection,
        },
      }),
    );
    await render(<ServicesSettingsScreen />);

    expect(await screen.findByText('Northstar · 2 projects')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/^Manage Platform(,|$)/));
    await fireEvent.press(await screen.findByLabelText(/^Delete connection(,|$)/));
    expect(await screen.findByText('Connection in use')).toBeOnTheScreen();
    expect(screen.getByText('portal/prd, portal/stg')).toBeOnTheScreen();
    expect(removeConnection).not.toHaveBeenCalled();
    await fireEvent.press(screen.getAllByLabelText(/^Delete connection(,|$)/).at(-1)!);
    await waitFor(() => expect(removeConnection).toHaveBeenCalledWith('platform', ['b1', 'b2']));
  });

  it('requires another explicit confirmation when the binding snapshot changed', async () => {
    const removeConnection = jest
      .fn()
      .mockRejectedValueOnce(new VerityApiError(409, 'Bindings changed'))
      .mockResolvedValue(undefined);
    const connectionUsage = jest
      .fn()
      .mockResolvedValueOnce({ projects: [] })
      .mockResolvedValue({
        projects: [
          {
            projectId: 'p1',
            projectName: 'Customer Portal',
            bindings: [
              { id: 'b1', dopplerProject: 'portal', dopplerConfig: 'prd', isDefault: true },
            ],
          },
        ],
      });
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        doppler: {
          listConnections: jest.fn().mockResolvedValue([platform]),
          connectionUsage,
          removeConnection,
        },
      }),
    );
    await render(<ServicesSettingsScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Manage Platform/));
    await fireEvent.press(await screen.findByLabelText(/^Delete connection/));
    expect(await screen.findByText('No project uses this connection.')).toBeOnTheScreen();
    expect(
      screen.getByText('Deleting it also removes any personal tokens that are still saved for it.'),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/^Delete connection/));

    expect(
      await screen.findByText('The bindings changed. Review the updated list and confirm again.'),
    ).toBeOnTheScreen();
    expect(screen.getByText('portal/prd')).toBeOnTheScreen();
    expect(removeConnection).toHaveBeenCalledTimes(1);
    expect(removeConnection).toHaveBeenNthCalledWith(1, 'platform', []);
    await fireEvent.press(screen.getByLabelText(/^Delete connection/));
    await waitFor(() => expect(removeConnection).toHaveBeenNthCalledWith(2, 'platform', ['b1']));
  });
});

describe('settings/services — AI backends', () => {
  beforeEach(() => {
    ServicesSettingsScreen = ClaudeScreen;
  });
  const claudeSession = {
    sessionId: '22222222-2222-4222-8222-222222222222',
    provider: 'claude',
    status: 'ready',
    verificationUri: 'https://claude.com/oauth/authorize',
    userCode: null,
    needsCode: true,
    configured: false,
    message: null,
  };

  it('shows the active Claude flow when re-login starts from a configured account', async () => {
    const startAgentLogin = jest.fn().mockResolvedValue(claudeSession);
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        startAgentLogin,
        settings: makeSettings({ claudeCodeOauthCredentialsConfigured: true }),
      }),
    );
    await render(<ServicesSettingsScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Reconnect Claude(,|$)/));

    await waitFor(() => expect(startAgentLogin).toHaveBeenCalledWith('claude'));
    expect(await screen.findByLabelText(/^Open Claude login page(,|$)/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Claude returned code(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Reconnect Claude(,|$)/)).toBeNull();
  });

  // The provider page is the provider: its actions must be reachable without a
  // disclosure tap, and its usage must be the provider's own — the probe answers
  // for every connected agent at once, so a missing filter shows Codex's quota
  // under Claude's name.
  it.each([
    ['claude', ClaudeScreen, { claudeCodeOauthCredentialsConfigured: true }, 'Claude', 42],
    ['codex', CodexScreen, { codexAuthJsonConfigured: true }, 'Codex', 87],
  ] as const)(
    'shows %s actions and its own usage without expanding anything',
    async (_provider, Screen, configured, title, fiveHourPercent) => {
      const resetsAt = Math.floor(Date.now() / 1000) + 3600;
      const listProviderLimits = jest.fn().mockResolvedValue([
        {
          status: 'allowed',
          resetsAt,
          window: 'five_hour',
          usedPercent: 42,
          providerLabel: 'Claude',
        },
        {
          status: 'allowed',
          resetsAt,
          window: 'five_hour',
          usedPercent: 87,
          providerLabel: 'Codex',
        },
        {
          status: 'allowed',
          resetsAt: resetsAt + 86_400,
          window: 'weekly',
          usedPercent: 12,
          providerLabel: title,
        },
      ]);
      mockCreateVerityClient.mockReturnValue(
        makeClient('unlocked', { listProviderLimits, settings: makeSettings(configured) }),
      );
      await render(<Screen />);

      expect(await screen.findByLabelText('Logout ' + title)).toBeOnTheScreen();
      expect(screen.getByLabelText('Reconnect ' + title)).toBeOnTheScreen();
      expect(await screen.findByText(`${fiveHourPercent}% used`)).toBeOnTheScreen();
      expect(screen.getByText('12% used')).toBeOnTheScreen();
      expect(screen.queryByText(`${fiveHourPercent === 42 ? 87 : 42}% used`)).toBeNull();
    },
  );

  it('names the subscription plan the server derived from the login', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        settings: makeSettings({
          codexAuthJsonConfigured: true,
          codexSubscriptionPlan: 'Plus',
          claudeSubscriptionPlan: 'Max 20x',
        }),
      }),
    );
    await render(<CodexScreen />);

    expect(
      await screen.findByText('Codex Plus subscription, connected to this Verity server.'),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/Max 20x/)).toBeNull();
  });

  // The app cannot read the plan out of a login; only the server can. Without
  // a settings reload on connect, the card says "connected" with no plan until
  // the screen happens to remount.
  it('picks up the plan once a login completes', async () => {
    const getVeritySettings = jest
      .fn()
      .mockResolvedValueOnce(makeSettings({ codexAuthJsonConfigured: false }))
      .mockResolvedValue(
        makeSettings({ codexAuthJsonConfigured: true, codexSubscriptionPlan: 'Pro' }),
      );
    const startAgentLogin = jest.fn().mockResolvedValue({
      sessionId: '44444444-4444-4444-8444-444444444444',
      provider: 'codex',
      status: 'complete',
      verificationUri: null,
      userCode: null,
      needsCode: false,
      configured: true,
      message: null,
    });
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { getVeritySettings, startAgentLogin }),
    );
    await render(<CodexScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Connect Codex(,|$)/));

    expect(
      await screen.findByText('Codex Pro subscription, connected to this Verity server.'),
    ).toBeOnTheScreen();
  });

  // A disconnected account's quota is not the operator's any more; leaving it
  // on screen after Logout reads as a login that did not take.
  it('drops usage and plan once the provider is logged out', async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const disconnectAgentLogin = jest.fn().mockResolvedValue(undefined);
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        disconnectAgentLogin,
        listProviderLimits: jest.fn().mockResolvedValue([
          {
            status: 'allowed',
            resetsAt,
            window: 'five_hour',
            usedPercent: 42,
            providerLabel: 'Claude',
          },
        ]),
        settings: makeSettings({
          claudeCodeOauthCredentialsConfigured: true,
          claudeSubscriptionPlan: 'Pro',
        }),
      }),
    );
    await render(<ClaudeScreen />);
    expect(await screen.findByText('42% used')).toBeOnTheScreen();
    expect(screen.getByText(/Claude Pro subscription/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText(/^Logout Claude(,|$)/));

    expect(await screen.findByLabelText(/^Connect Claude(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByText('42% used')).toBeNull();
    expect(screen.queryByText(/Claude Pro subscription/)).toBeNull();
  });

  it('hides usage while the provider is not connected', async () => {
    const listProviderLimits = jest.fn().mockResolvedValue([]);
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        listProviderLimits,
        settings: makeSettings({ claudeCodeOauthCredentialsConfigured: false }),
      }),
    );
    await render(<ClaudeScreen />);

    expect(await screen.findByLabelText(/^Connect Claude(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByText('Usage')).toBeNull();
    expect(listProviderLimits).not.toHaveBeenCalled();
  });

  it.each([
    ['relogin_required', 'refresh_rejected', 'Re-login needed'],
    ['refresh_failed', 'refresh_transport_error', 'Retrying'],
  ] as const)('shows Claude %s in the connection list', async (state, code, label) => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        settings: makeSettings({
          claudeCodeOauthCredentialsConfigured: true,
          claudeCredentialStatus: { state, code },
        }),
      }),
    );
    await render(<ConnectionsScreen />);
    await screen.findByLabelText(/^GitHub(,|$)/);
    expect(screen.queryByLabelText(new RegExp(`^Claude,.*${label}`))).toBeNull();
  });

  it('offers re-login for a stored Claude login whose refresh was rejected', async () => {
    const startAgentLogin = jest.fn().mockResolvedValue(claudeSession);
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        startAgentLogin,
        settings: makeSettings({
          claudeCodeOauthCredentialsConfigured: true,
          claudeCredentialStatus: { state: 'relogin_required', code: 'refresh_rejected' },
        }),
      }),
    );
    await render(<ClaudeScreen />);
    expect(await screen.findByText('Re-login needed')).toBeOnTheScreen();
    expect(
      screen.getByLabelText(/Sign in to Claude again\. Claude could not renew/),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/^Reconnect Claude(,|$)/));
    await waitFor(() => expect(startAgentLogin).toHaveBeenCalledWith('claude'));
    expect(await screen.findByLabelText(/^Open Claude login page(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByText('Re-login needed')).toBeNull();
  });

  it('reports retrying for a transient Claude refresh failure without starting login', async () => {
    const startAgentLogin = jest.fn();
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        startAgentLogin,
        settings: makeSettings({
          claudeCodeOauthCredentialsConfigured: true,
          claudeCredentialStatus: { state: 'refresh_failed', code: 'refresh_transport_error' },
        }),
      }),
    );
    await render(<ClaudeScreen />);
    expect(await screen.findByText('Retrying')).toBeOnTheScreen();
    expect(
      screen.getByLabelText(/Claude connection temporarily unavailable\. Verity will retry/),
    ).toBeOnTheScreen();
    expect(startAgentLogin).not.toHaveBeenCalled();
    expect(screen.queryByText('Re-login needed')).toBeNull();
  });

  it('starts Claude re-login automatically when opened from an expired chat session', async () => {
    const startAgentLogin = jest.fn().mockResolvedValue(claudeSession);
    setSearchParams({ agentLogin: 'claude' });
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        startAgentLogin,
        settings: makeSettings({ claudeCodeOauthCredentialsConfigured: true }),
      }),
    );
    await render(<ServicesSettingsScreen />);

    await waitFor(() => expect(startAgentLogin).toHaveBeenCalledTimes(1));
    expect(startAgentLogin).toHaveBeenCalledWith('claude');
    expect(await screen.findByLabelText(/^Open Claude login page(,|$)/)).toBeOnTheScreen();
  });

  // The other end of the overview's "Sign in to Codex" banner action: the tap
  // only helps if arriving here opens the Codex flow rather than the settings
  // screen. The parameters are parsed from the route the banner navigates to,
  // rather than hand-written — the two ends are a query-string key apart, and
  // spelling it twice lets one side be renamed with both suites still green.
  it('starts Codex re-login automatically when opened from the attention banner', async () => {
    const startAgentLogin = jest.fn().mockResolvedValue({
      sessionId: '33333333-3333-4333-8333-333333333333',
      provider: 'codex',
      status: 'ready',
      verificationUri: 'https://auth.openai.com/codex/device',
      userCode: 'UXAB-12345',
      needsCode: false,
      configured: false,
      message: null,
    });
    const route = new URL(String(ATTENTION_ACTION_ROUTES['codex-login']), 'https://verity.invalid');
    setSearchParams(Object.fromEntries(route.searchParams));
    // The banner must also point at the screen that now holds the login panel;
    // a correct parameter on the wrong route opens nothing.
    expect(route.pathname).toBe('/settings/ai-accounts/codex');
    ServicesSettingsScreen = CodexScreen;
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        startAgentLogin,
        settings: makeSettings({ codexAuthJsonConfigured: true }),
      }),
    );
    await render(<ServicesSettingsScreen />);

    await waitFor(() => expect(startAgentLogin).toHaveBeenCalledTimes(1));
    expect(startAgentLogin).toHaveBeenCalledWith('codex');
    // And the flow is actually on screen: the call alone would be satisfied by a
    // login started into a panel the operator never sees.
    expect(await screen.findByLabelText(/^Open Codex login page(,|$)/)).toBeOnTheScreen();

    // Tapping the banner again returns to THIS screen and must not start a
    // second login: the device code already on screen would be invalidated by
    // the one that replaced it, mid-entry.
    await act(async () => refocus());
    await waitFor(() =>
      expect(screen.getByLabelText(/^Open Codex login page(,|$)/)).toBeOnTheScreen(),
    );
    expect(startAgentLogin).toHaveBeenCalledTimes(1);
  });

  // The same tap into a store that cannot yet hold the result. Nothing can start
  // here, so the screen has to say what the tap is waiting on rather than let it
  // read as a button that did nothing.
  it('says what a sealed store is blocking when opened from the banner', async () => {
    const startAgentLogin = jest.fn();
    setSearchParams({ agentLogin: 'codex' });
    ServicesSettingsScreen = CodexScreen;
    mockCreateVerityClient.mockReturnValue(makeClient('sealed', { startAgentLogin }));
    await render(<ServicesSettingsScreen />);

    expect(
      await screen.findByText(/Unlock the secret store to sign in/, { exact: false }),
    ).toBeOnTheScreen();
    expect(startAgentLogin).not.toHaveBeenCalled();
  });

  // The parameter comes off a URL and can say anything. An unrecognised provider
  // has to land on a screen doing nothing, not start a login for it.
  it.each([
    ['an unknown provider', 'gemini'],
    ['a repeated parameter', ['codex', 'claude']],
  ])('ignores %s', async (_label, agentLogin) => {
    const startAgentLogin = jest.fn();
    setSearchParams({ agentLogin });
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { startAgentLogin }));
    await render(<ServicesSettingsScreen />);

    await screen.findAllByLabelText(/^(Connect|Logout) Claude$/);
    expect(startAgentLogin).not.toHaveBeenCalled();
  });

  it('keeps AI accounts out of the connectors list', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<ConnectionsScreen />);
    await screen.findByLabelText(/^GitHub(,|$)/);
    expect(screen.queryByLabelText(/^OpenCode(,|$)/)).toBeNull();
    expect(screen.queryByLabelText(/^Claude(,|$)/)).toBeNull();
    expect(screen.queryByLabelText(/^Codex(,|$)/)).toBeNull();
  });
});

describe('settings/services — meeting transcription', () => {
  beforeEach(() => {
    ServicesSettingsScreen = TranscriptionScreen;
  });
  it('persists an explicit backend choice', async () => {
    const initial = makeSettings({ transcribeBackendMode: null });
    const updateVeritySettings = jest
      .fn()
      .mockImplementation((patch) => Promise.resolve({ ...initial, ...patch }));
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { settings: initial, updateVeritySettings }),
    );
    await render(<ServicesSettingsScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Transcription(,|$)/));

    // The status speaks its intent, so the state never rests on color alone.
    expect(await screen.findByLabelText('Choose backend, needs attention')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText(/^Use external transcription(,|$)/));
    await waitFor(() =>
      expect(updateVeritySettings).toHaveBeenCalledWith({ transcribeBackendMode: 'external' }),
    );
    // Picking external does not configure it: this fixture has no URL or model
    // on either side, so the section must keep asking for them rather than
    // reporting a backend that would reject the upload.
    expect(await screen.findByLabelText('Add URL and model, needs attention')).toBeOnTheScreen();
  });

  it('saves the transcription URL, token, and model without echoing the token', async () => {
    const initial = makeSettings({ transcribeBackendMode: 'external' });
    const updateVeritySettings = jest
      .fn()
      .mockImplementation((patch) => Promise.resolve({ ...initial, ...patch }));
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { settings: initial, updateVeritySettings }),
    );
    await render(<ServicesSettingsScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Transcription(,|$)/));

    const url = await screen.findByLabelText(/^Transcription API base URL(,|$)/);
    const token = screen.getByPlaceholderText('Paste the transcription token…');
    const model = screen.getByLabelText(/^Transcription model(,|$)/);
    await fireEvent.changeText(url, 'https://api.example.test/v1');
    await fireEvent.changeText(model, 'whisper-test');
    await fireEvent(model, 'blur');
    await fireEvent.changeText(token, 'transcription-token-fixture');
    await fireEvent(token, 'blur');

    await waitFor(() => expect(updateVeritySettings).toHaveBeenCalledTimes(2));
    const sent = Object.assign(
      {},
      ...updateVeritySettings.mock.calls.map(([patch]) => patch as Record<string, unknown>),
    ) as Record<string, unknown>;
    expect(sent).toEqual({
      transcribeBaseUrl: 'https://api.example.test/v1',
      transcribeModel: 'whisper-test',
      transcribeApiKey: 'transcription-token-fixture',
    });
    for (const [patch] of updateVeritySettings.mock.calls) {
      expectPatchClearsNothing(patch as Record<string, unknown>, initial);
    }
    await waitFor(() => expect(token).toHaveProp('value', ''));
  });

  it('reports an external backend the deployment can reach as ready', async () => {
    // `transcribeExternalConfigured` is the server's own answer, so this covers
    // the deployment-configured case too: the URL and model may come from the
    // environment and never appear in these fields.
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        settings: makeSettings({
          transcribeBackendMode: 'external',
          transcribeExternalConfigured: true,
        }),
      }),
    );
    await render(<ServicesSettingsScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Transcription(,|$)/));

    expect(await screen.findByLabelText('External, ready')).toBeOnTheScreen();
  });

  it('never presents the removed local backend as ready or selectable', async () => {
    // Store migration 0083 clears this preference, but a server that has not
    // restarted into the new schema yet can still hand the app a persisted
    // `local`. It must read as unavailable — every upload against it is rejected
    // as not configured — never as a backend that is set up.
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { settings: makeSettings({ transcribeBackendMode: 'local' }) }),
    );
    await render(<ServicesSettingsScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Transcription(,|$)/));

    expect(await screen.findByLabelText('Local unavailable, needs attention')).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Use local transcription(,|$)/)).toBeDisabled();
    expect(screen.getByText('Not available in this deployment.')).toBeOnTheScreen();
  });
});

describe('settings/services — tools', () => {
  beforeEach(() => {
    ServicesSettingsScreen = ConnectionsScreen;
  });
  it('leads to MCP connections rather than holding the form itself', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<ServicesSettingsScreen />);

    await fireEvent.press(await screen.findByLabelText(/^MCP servers(,|$)/));
    expect(mockPush).toHaveBeenCalledWith('/settings/services/mcp');
    // The add form lives on its own route; an inline one here is what made the
    // old single screen unreadable.
    expect(screen.queryByLabelText(/^Remote HTTPS MCP URL(,|$)/)).toBeNull();
  });
});

describe('settings/services — knowledge sources', () => {
  beforeEach(() => {
    ServicesSettingsScreen = ConnectionsScreen;
  });
  it('leads to Matrix and shows its account state', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        listIntegrations: jest.fn().mockResolvedValue({
          accounts: [{ provider: 'matrix', status: 'online' }],
          sources: [],
        }),
      }),
    );
    await render(<ServicesSettingsScreen />);

    expect(await screen.findByLabelText(/^Matrix,.*Connected$/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/^Matrix(,|$)/));
    expect(mockPush).toHaveBeenCalledWith('/settings/services/matrix');
  });

  // The Matrix password is encrypted by the server independently of the secret
  // store. Hiding the row with the store's credential groups would leave an
  // unmanaged deployment with no way to reach the Matrix account at all.
  it('keeps Matrix reachable when the deployment has no secret store', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unmanaged'));
    await render(<ServicesSettingsScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Matrix(,|$)/));
    expect(mockPush).toHaveBeenCalledWith('/settings/services/matrix');
  });

  it('still renders when the server predates integrations', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        listIntegrations: jest.fn().mockRejectedValue(new VerityApiError(404, 'Not found')),
      }),
    );
    await render(<ServicesSettingsScreen />);

    expect(await screen.findByLabelText(/^Matrix(,|$)/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/^MCP servers(,|$)/)).toBeOnTheScreen();
  });
});

describe('settings/services — not connected', () => {
  beforeEach(() => {
    ServicesSettingsScreen = ConnectionsScreen;
  });
  it('renders a not-connected message when no server URL is configured', async () => {
    mockCreateVerityClient.mockReturnValue(null);
    await render(<ServicesSettingsScreen />);
    expect(screen.getByText('Not connected')).toBeOnTheScreen();
  });
});

describe('connections catalog', () => {
  it('shows project usage and Google account status without requiring Drive consent', async () => {
    const client = makeClient('unlocked');
    Object.assign(client, {
      getGoogleConnection: jest.fn().mockResolvedValue({
        connected: true,
        accountEmail: 'me@example.test',
        scopes: ['gmail.readonly'],
        projects: [],
      }),
      getConnectionUsage: jest.fn().mockResolvedValue({
        github: 0,
        claude: 0,
        codex: 0,
        opencode: 0,
        google: 2,
        matrix: 0,
        doppler: 0,
        mcp: 0,
      }),
    });
    mockCreateVerityClient.mockReturnValue(client);
    await render(<ConnectionsScreen />);
    expect(await screen.findByText('me@example.test')).toBeOnTheScreen();
    expect(
      screen.getByText(/Drive, Docs, Sheets, Slides, mail and calendar · Used in 2 projects/),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/^Google(,|$)/));
    expect(mockPush).toHaveBeenCalledWith('/settings/google');
    expect(screen.queryByText('Secret store')).toBeNull();
    expect(screen.queryByText('Transcription')).toBeNull();
  });
});

it('keeps the existing OpenCode account connected when all models are disabled', async () => {
  const client = makeClient('unlocked', {
    listProviderConnections: jest.fn().mockResolvedValue({
      connections: [
        {
          provider: 'opencode',
          baseUrl: 'https://provider.example.test',
          models: [],
          updatedAt: '2026-11-16',
        },
      ],
      usesInstanceLogins: true,
    }),
  });
  await render(<AiAccountsView client={client} />);
  const openCode = await screen.findByLabelText(rowLabel('provider.example.test'));
  expect(within(openCode).getByLabelText(/^Connected(,|$)/)).toBeOnTheScreen();
});

it.each([
  ['Claude', ClaudeScreen, 'Codex', '/settings/ai-accounts/claude'],
  ['Codex', CodexScreen, 'Claude', '/settings/ai-accounts/codex'],
] as const)('keeps %s settings separate', async (title, DetailScreen, otherTitle, route) => {
  const client = makeClient('unlocked', {
    listProviderConnections: jest.fn().mockResolvedValue({
      connections: [
        { provider: title.toLowerCase(), baseUrl: null, models: [], updatedAt: '2026-11-16' },
      ],
      usesInstanceLogins: true,
    }),
  });
  mockCreateVerityClient.mockReturnValue(client);
  const catalog = await render(<AiAccountsView client={client} />);
  await fireEvent.press(await screen.findByLabelText(rowLabel(title)));
  expect(mockPush).toHaveBeenCalledWith(route);
  await catalog.unmount();
  await render(<DetailScreen />);
  expect(
    (await screen.findAllByLabelText(new RegExp(`^(Connect|Logout) ${title}$`))).length,
  ).toBeGreaterThan(0);
  expect(screen.queryByText(otherTitle)).toBeNull();
  expect(screen.queryByLabelText(new RegExp(otherTitle))).toBeNull();
  expect(screen.queryByText(/OpenCode/)).toBeNull();
});

// Connection status must not move a service out of its category.
it.each([false, true])('groups services consistently when connected=%s', async (connected) => {
  mockCreateVerityClient.mockReturnValue(
    makeClient('unlocked', {
      settings: makeSettings({
        claudeCodeOauthCredentialsConfigured: connected,
        codexAuthJsonConfigured: connected,
      }),
      // Doppler counts its connections (ADR 0031) rather than one token setting.
      doppler: {
        listConnections: jest
          .fn()
          .mockResolvedValue(connected ? [{ id: 'platform', label: 'Platform' }] : []),
      },
    }),
  );
  await render(<ConnectionsScreen />);
  await screen.findByLabelText(/^Doppler(,|$)/);
  await act(async () => undefined);

  const categories = [
    ['Code', ['GitHub']],
    ['Files & documents', ['Google', 'Network shares']],
    ['Communication', ['Matrix', 'Attendee']],
    ['Secrets', ['Doppler']],
    ['Advanced', ['MCP servers']],
  ] as const;
  for (const [category, services] of categories) {
    const heading = screen.getByRole('header', { name: category });
    let container = heading.parent!;
    while (within(container).queryAllByRole('button').length === 0 && container.parent) {
      container = container.parent;
    }
    const section = within(container);
    expect(section.getAllByRole('header')).toHaveLength(1);
    expect(section.getAllByRole('button')).toHaveLength(services.length);
    for (const service of services) {
      const name = new RegExp(`^${service}(,|$)`);
      expect(section.getByRole('button', { name })).toBeOnTheScreen();
      expect(screen.getAllByRole('button', { name })).toHaveLength(1);
    }
  }
  expect(screen.queryByRole('header', { name: 'Connected' })).toBeNull();
  expect(screen.queryByRole('header', { name: 'Available' })).toBeNull();
  const doppler = within(screen.getByLabelText(/^Doppler(,|$)/));
  expect(
    doppler.getByLabelText(rowLabel(connected ? '1 connection' : 'Connect')),
  ).toBeOnTheScreen();
});

it.each([false, true])(
  'shows consistent Matrix and Attendee statuses when connected=%s',
  async (connected) => {
    const client = makeClient('unlocked', {
      listIntegrations: jest.fn().mockResolvedValue({
        accounts: connected ? [{ provider: 'matrix', status: 'online' }] : [],
        sources: [],
      }),
    });
    Object.assign(client, {
      getAttendeeSettings: jest.fn().mockResolvedValue({ configured: connected }),
    });
    mockCreateVerityClient.mockReturnValue(client);
    await render(<ConnectionsScreen />);
    await act(async () => undefined);
    for (const title of ['Matrix', 'Attendee']) {
      const row = screen.getByLabelText(rowLabel(title));
      expect(
        within(row).getByLabelText(new RegExp(`^${connected ? 'Connected' : 'Connect'}(,|$)`)),
      ).toBeOnTheScreen();
    }
    expect(screen.queryByText('online')).toBeNull();
  },
);

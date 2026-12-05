// The GitHub settings screen: repository access, commit author, signing key.
//
// The guard this suite exists for is the second one below. Settings used to be
// one screen whose save sent every field it held; split across five screens,
// that same patch shape means saving a commit name here would send `null` for
// the Doppler token, the OpenCode endpoint and the transcription backend — all
// of them fields this screen never rendered, all of them cleared without a word
// on screen. This screen owns two keys, and a save from it may mention no other.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('react-native/Libraries/Linking/Linking', () =>
  require('./support/settingsHarness').linkingMock(),
);
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());

import GitHubSettingsScreen from '../app/settings/github';
import {
  expectPatchClearsNothing,
  makeClient,
  makeSettings,
  mockCreateVerityClient,
  mockOpenURL,
  mockPush,
  refocus,
  resetSettingsHarness,
} from './support/settingsHarness';

afterEach(() => {
  resetSettingsHarness();
  jest.restoreAllMocks();
});

describe('settings/github — commit author', () => {
  it('keeps controls collapsed and saves author edits when closing', async () => {
    const initial = makeSettings();
    const updateVeritySettings = jest
      .fn()
      .mockImplementation((patch) => Promise.resolve({ ...initial, ...patch }));
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { settings: initial, updateVeritySettings }),
    );
    await render(<GitHubSettingsScreen />);

    expect(await screen.findByText('Connected')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Manage GitHub connection')).toBeNull();
    expect(screen.queryByLabelText('Commit name')).toBeNull();
    expect(screen.queryByLabelText('Open GitHub SSH key settings')).toBeNull();
    await fireEvent.press(screen.getByText('Author identity'));
    await fireEvent.changeText(screen.getByLabelText('Commit name'), 'Draft author');
    await fireEvent.press(screen.getByText('Author identity'));
    expect(screen.queryByLabelText('Commit name')).toBeNull();
    await fireEvent.press(screen.getByText('Author identity'));
    expect(screen.getByLabelText('Commit name')).toHaveDisplayValue('Draft author');
    await waitFor(() =>
      expect(updateVeritySettings).toHaveBeenCalledWith({ gitUserName: 'Draft author' }),
    );
  });

  it('auto-saves the author fields on blur, with no Save button anywhere', async () => {
    const initial = makeSettings();
    const updateVeritySettings = jest
      .fn()
      .mockImplementation((patch) => Promise.resolve({ ...initial, ...patch }));
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { settings: initial, updateVeritySettings }),
    );
    await render(<GitHubSettingsScreen />);

    await fireEvent.press(await screen.findByText('Author identity'));
    const name = await screen.findByLabelText('Commit name');
    await fireEvent.changeText(name, 'new-bot');
    expect(screen.getByText('Unsaved changes')).toBeOnTheScreen();
    await fireEvent(name, 'blur');

    await waitFor(() => expect(updateVeritySettings).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('All changes saved')).toBeOnTheScreen();
    expect(updateVeritySettings.mock.calls[0]?.[0]).toEqual({ gitUserName: 'new-bot' });
    expect(screen.queryByLabelText('Save Verity settings')).toBeNull();
  });

  // The landmine. A save from this screen may carry only what this screen shows;
  // `expectPatchClearsNothing` checks the general shape of the failure — no key
  // going out as `null` while the server holds a value for it — against the
  // loaded record rather than a restated list of the other screens' fields.
  it('sends no field this screen does not render', async () => {
    const initial = makeSettings({
      dopplerServiceTokenConfigured: true,
      opencodeBaseUrl: 'https://api.example.test/v1',
      opencodeModels: 'gpt-4.1',
      transcribeBaseUrl: 'https://transcribe.example.test/v1',
      transcribeModel: 'whisper-large-v3',
      transcribeBackendMode: 'external',
    });
    const updateVeritySettings = jest
      .fn()
      .mockImplementation((patch) => Promise.resolve({ ...initial, ...patch }));
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { settings: initial, updateVeritySettings }),
    );
    await render(<GitHubSettingsScreen />);

    await fireEvent.press(await screen.findByText('Author identity'));
    const email = await screen.findByLabelText('Commit email');
    await fireEvent.changeText(email, 'bot@acme.test');
    await fireEvent(email, 'blur');

    await waitFor(() => expect(updateVeritySettings).toHaveBeenCalledTimes(1));
    const patch = updateVeritySettings.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(Object.keys(patch)).toEqual(['gitUserEmail']);
    expectPatchClearsNothing(patch, initial);
  });

  it('retries a failed author auto-save from the error banner', async () => {
    const initial = makeSettings();
    const updateVeritySettings = jest
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ ...initial, gitUserName: 'retry-bot' });
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { settings: initial, updateVeritySettings }),
    );
    await render(<GitHubSettingsScreen />);

    await fireEvent.press(await screen.findByText('Author identity'));
    const name = await screen.findByLabelText('Commit name');
    await fireEvent.changeText(name, 'retry-bot');
    await fireEvent(name, 'blur');
    expect(await screen.findByText('Could not save settings')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Retry'));

    await waitFor(() => expect(updateVeritySettings).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('All changes saved')).toBeOnTheScreen();
  });

  it('does not save a field the operator only tabbed through', async () => {
    const updateVeritySettings = jest.fn();
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { updateVeritySettings }));
    await render(<GitHubSettingsScreen />);

    await fireEvent.press(await screen.findByText('Author identity'));
    const name = await screen.findByLabelText('Commit name');
    await fireEvent(name, 'blur');
    await fireEvent(screen.getByLabelText('Commit email'), 'blur');

    // Nothing changed, so there is nothing to write — an unchanged PATCH would
    // still bump `updatedAt` and mark running containers as out of date.
    await waitFor(() => expect(screen.getByText('All changes saved')).toBeOnTheScreen());
    expect(updateVeritySettings).not.toHaveBeenCalled();
  });

  // A stale summary would conceal draft edits as soon as the author row closes.
  it('updates the author summary as soon as both fields are filled', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        settings: makeSettings({
          gitUserName: '',
          gitUserEmail: '',
          gitSshPrivateKeyConfigured: false,
          gitSshPrivateKeyPath: '',
        }),
      }),
    );
    await render(<GitHubSettingsScreen />);

    await fireEvent.press(await screen.findByText('Author identity'));
    const name = await screen.findByLabelText('Commit name');
    expect(screen.queryByText('Ready')).toBeNull();

    await fireEvent.changeText(name, 'new-bot');
    await fireEvent.changeText(screen.getByLabelText('Commit email'), 'bot@acme.test');

    // The summary must update before a save, while the draft is still local.
    await waitFor(() => expect(screen.getByText('new-bot · bot@acme.test')).toBeOnTheScreen());
  });
});

describe('settings/github — repository access', () => {
  it('links to the standalone manage screen instead of editing App credentials here', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<GitHubSettingsScreen />);

    await fireEvent.press(await screen.findByText('GitHub connection'));
    const manage = await screen.findByLabelText('Manage GitHub connection');
    // The App id / installation id are plumbing, not settings: they stay off
    // this screen, and the private key is pasted on /github-connect.
    expect(screen.queryByText('123456')).toBeNull();
    expect(screen.queryByText('78901234')).toBeNull();
    expect(screen.queryByPlaceholderText('Paste PEM…')).toBeNull();
    expect(screen.getByText('Connected')).toBeOnTheScreen();

    await fireEvent.press(manage);
    expect(mockPush).toHaveBeenCalledWith('/github-connect');
  });

  it('does not report a partial GitHub credential tuple as connected', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        settings: makeSettings({
          githubAppId: null,
          githubAppInstallationId: null,
          githubAppPrivateKeyConfigured: true,
        }),
      }),
    );
    await render(<GitHubSettingsScreen />);

    expect(await screen.findByText('Not connected')).toBeOnTheScreen();
  });

  it('refreshes the connection status after returning from GitHub Connect', async () => {
    const disconnected = makeSettings({
      githubAppId: null,
      githubAppInstallationId: null,
      githubAppPrivateKeyConfigured: false,
    });
    const getVeritySettings = jest
      .fn()
      .mockResolvedValueOnce(disconnected)
      .mockResolvedValue(makeSettings());
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { getVeritySettings }));
    await render(<GitHubSettingsScreen />);

    expect(await screen.findByText('Not connected')).toBeOnTheScreen();
    await act(async () => refocus());

    expect(await screen.findByText('Connected')).toBeOnTheScreen();
  });

  it('renders a not-connected message when no server URL is configured', async () => {
    mockCreateVerityClient.mockReturnValue(null);
    await render(<GitHubSettingsScreen />);
    expect(screen.getByText('Not connected')).toBeOnTheScreen();
  });
});

describe('settings/github — verified commits', () => {
  it('creates a missing signing key without sending the user back through onboarding', async () => {
    const publicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIgenerated verity';
    const generateSigningKey = jest.fn().mockResolvedValue({ ok: true, publicKey });
    const missingIdentity = makeSettings({
      gitUserName: null,
      gitUserEmail: null,
      gitSshPrivateKeyConfigured: false,
      gitSshPrivateKeyPath: null,
    });
    const getVeritySettings = jest
      .fn()
      .mockResolvedValueOnce(missingIdentity)
      .mockResolvedValue(
        makeSettings({ gitSshPrivateKeyConfigured: true, gitSshPublicKeyConfigured: true }),
      );
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        getVeritySettings,
        getSigningKey: jest.fn().mockResolvedValue({ configured: false, publicKey: null }),
        generateSigningKey,
      }),
    );
    await render(<GitHubSettingsScreen />);

    await fireEvent.press(await screen.findByText('Signing'));
    await fireEvent.press(await screen.findByLabelText('Create signing key'));

    await waitFor(() => expect(generateSigningKey).toHaveBeenCalledWith(undefined));
    expect(await screen.findByText(publicKey)).toBeOnTheScreen();
    await waitFor(() => expect(screen.getByText('Ready')).toBeOnTheScreen());
  });

  it('shows the public signing key and offers the GitHub page to paste it into', async () => {
    const publicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIexamplekeymaterial verity';
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        getSigningKey: jest.fn().mockResolvedValue({ configured: true, publicKey }),
      }),
    );
    await render(<GitHubSettingsScreen />);

    await fireEvent.press(await screen.findByText('Signing'));
    expect(await screen.findByText(publicKey)).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Open GitHub SSH key settings'));
    // The key is added on GitHub's own page; the app only takes the operator
    // there. Any other destination sends them somewhere it cannot be pasted.
    expect(mockOpenURL).toHaveBeenCalledWith('https://github.com/settings/ssh/new');
  });

  it('offers a retry when the signing key could not be loaded', async () => {
    const getSigningKey = jest
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ configured: false, publicKey: null });
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { getSigningKey }));
    await render(<GitHubSettingsScreen />);

    await fireEvent.press(await screen.findByText('Signing'));
    await fireEvent.press(await screen.findByLabelText('Retry loading signing key'));
    await waitFor(() => expect(getSigningKey).toHaveBeenCalledTimes(2));
  });
});

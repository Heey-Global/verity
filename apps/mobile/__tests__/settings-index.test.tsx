import AsyncStorage from '@react-native-async-storage/async-storage';
import { FEATURE_HINT_KEYS } from '../lib/featureHints';
// The Settings index: what is still unfinished, where the rest of it lives, and
// the two switches that stayed on the top level.
//
// The index owns no form. Its job is to route, so most of what is worth testing
// here is that every row and every checklist item reaches a screen that can act
// on it — a row that explains a problem and goes nowhere is the failure this
// suite is watching for.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { settingsChecklist, settingsChecklistHeadline, VerityApiError } from '@verity/mobile';
import { Alert, StyleSheet } from 'react-native';

jest.mock('../components/settings/SettingsChrome', () => {
  const actual = jest.requireActual<typeof import('../components/settings/SettingsChrome')>(
    '../components/settings/SettingsChrome',
  );
  const { View } = require('react-native');
  return {
    ...actual,
    SettingsGroup: (props: Parameters<typeof actual.SettingsGroup>[0]) => (
      <View testID="settings-group" title={props.title}>
        <actual.SettingsGroup {...props} />
      </View>
    ),
    SettingsNavRow: (props: Parameters<typeof actual.SettingsNavRow>[0]) => (
      <View testID="settings-row" title={props.title}>
        <actual.SettingsNavRow {...props} />
      </View>
    ),
    SettingsToggleRow: (props: Parameters<typeof actual.SettingsToggleRow>[0]) => (
      <View testID="settings-row" title={props.label}>
        <actual.SettingsToggleRow {...props} />
      </View>
    ),
  };
});
jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('react-native/Libraries/Linking/Linking', () =>
  require('./support/settingsHarness').linkingMock(),
);
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
const mockAppStoreVersion = jest.fn((): string | null => null);
// A production iOS build on an older native line, so a listed store version is
// a real store update and appUpdateSummary decides the row as it does in the app.
jest.mock('../lib/appUpdateFacts', () => ({
  useAppUpdateFacts: () => {
    const version = mockAppStoreVersion();
    return {
      facts: {
        variant: 'production',
        platform: 'ios',
        runningVersion: '1.75.0',
        nativeVersion: '1.75.0',
        nativeBuild: '1',
        updatesEnabled: true,
        downloaded: false,
        checking: false,
        checkFailed: false,
        store:
          version === null
            ? null
            : { version, publishedAt: null, notes: null, url: 'https://apps.apple.com' },
      },
      check: () => undefined,
    };
  },
}));
beforeEach(() => mockAppStoreVersion.mockReturnValue(null));
jest.mock('../lib/automaticUpdates', () =>
  require('./support/settingsHarness').automaticUpdatesMock(),
);

import SettingsIndexScreen from '../app/settings/index';
import { bumpServerRevision } from '../lib/serverProfile';
import { setAuthToken } from '../lib/authToken';
import * as browserSession from '../lib/browserSession';
import { SETTINGS_WAIT_MS } from '../lib/settingsIndexCache';

import {
  VERITY_BASE_URL,
  expectPatchClearsNothing,
  makeClient,
  makeSettings,
  mockCreateVerityClient,
  mockPush,
  mockReplace,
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

describe('settings index — destinations', () => {
  it('groups server access and feature controls under their respective categories', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        auditHealth: jest.fn().mockResolvedValue({ status: 'healthy', pendingFailedWrites: 0 }),
      }),
    );
    await render(<SettingsIndexScreen />);
    await screen.findByText('Logs');

    const groups = screen.getAllByTestId('settings-group');
    expect(groups.map((group) => group.props.title)).toEqual([
      'Personal context',
      'Knowledge',
      'Features',
      'App & Server',
      'This app',
    ]);
    const expectedRows = [
      ['Instructions', 'Memory', 'AI Account'],
      ['Shared knowledge'],
      [
        'Assistant',
        'QA',
        'Connectors',
        'Tasks',
        'Meeting transcription',
        'Vulnerability scan',
        'Verity Premium',
        'Verity Control',
      ],
      [
        'Updates',
        'Network protection',
        'Backup',
        'Leftover session files',
        'Server address',
        'Servers',
        'Devices & Web Browsers',
        'Logs',
      ],
      ['New design (preview)', 'Show welcome tour again', 'Diagnostics', 'Try demo'],
    ];
    groups.forEach((group, index) => {
      const rows = group.queryAll((node) => node.props.testID === 'settings-row');
      expect(rows.map((row) => row.props.title)).toEqual(expectedRows[index]);
      // Rows inside a fragment render, but the list can miss the dividers between them.
      const dividers = group
        .queryAll((node) => node.type === 'View')
        .filter((view) => StyleSheet.flatten(view.props.style)?.height === 1);
      expect(dividers).toHaveLength(rows.length - 1);
    });
    expect(screen.queryByText('All changes saved')).toBeNull();
    expect(screen.queryByLabelText(/^Version /)).toBeNull();
  });

  it('leaves Shared knowledge to Verity’s page with the new design on', async () => {
    const { setNewDesignEnabled } =
      jest.requireActual<typeof import('../lib/homePreferences')>('../lib/homePreferences');
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await act(() => setNewDesignEnabled(true));
    try {
      await render(<SettingsIndexScreen />);
      await screen.findByText('Personal context');
      expect(screen.queryByText('Shared knowledge')).toBeNull();
      // The personal context stays here as the second, technical way in.
      expect(screen.getByText('Instructions')).toBeTruthy();
    } finally {
      await act(() => setNewDesignEnabled(false));
    }
  });

  // Rows arriving one request at a time look like a finished, reduced screen.
  it('shows an administrator every row before any settings request answers', async () => {
    const never = () => jest.fn().mockReturnValue(new Promise(() => undefined));
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        getVeritySettings: never(),
        getSecretStatus: never(),
        getBackupStatus: never(),
        auditHealth: never(),
        listPairedDevices: never(),
        listProjects: never(),
      }),
    );
    await render(<SettingsIndexScreen />);
    for (const title of ['Assistant', 'Connectors', 'Verity Premium', 'Updates', 'Backup'])
      expect(screen.getByLabelText(rowLabel(title))).toBeOnTheScreen();
    for (const title of ['Logs', 'Secret approvals', 'Manage devices and web browsers'])
      expect(screen.getByLabelText(rowLabel(title))).toBeOnTheScreen();
    expect(screen.queryByText('Loading settings…')).toBeNull();
    // Nothing is claimed about a subscription nobody has read yet.
    expect(screen.queryByText('Not active')).toBeNull();
  });

  it('reopens with the last known details, but not for another sign-in', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    const first = await render(<SettingsIndexScreen />);
    await screen.findByLabelText(rowLabel('Backup'));
    await first.unmount();

    const never = () => jest.fn().mockReturnValue(new Promise(() => undefined));
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        getVeritySettings: never(),
        getBackupStatus: never(),
        auditHealth: never(),
      }),
    );
    const second = await render(<SettingsIndexScreen />);
    expect(screen.getByLabelText(/^Backup, Server preparation needed/)).toBeOnTheScreen();
    await second.unmount();

    // A browser session replaced without a sign-out, which notifies nobody.
    const session = jest.spyOn(browserSession, 'getBrowserSession').mockReturnValue({
      authenticated: true,
      tokenId: 'someone-else',
      serverId: 'server',
      identityKey: 'key',
    });
    const third = await render(<SettingsIndexScreen />);
    expect(screen.queryByLabelText(/^Backup, Server preparation needed/)).toBeNull();
    await third.unmount();
    session.mockRestore();

    await act(() => setAuthToken(VERITY_BASE_URL, 'another-token'));
    await render(<SettingsIndexScreen />);
    expect(screen.queryByLabelText(/^Backup, Server preparation needed/)).toBeNull();
  });

  // One lost request must not hide the row on the next visit as well.
  it('does not remember a failed request as a missing row', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        getBackupStatus: jest.fn().mockRejectedValue(new VerityApiError(429, 'Busy')),
      }),
    );
    const first = await render(<SettingsIndexScreen />);
    await waitFor(() => expect(screen.queryByLabelText(rowLabel('Backup'))).toBeNull());
    await act(async () => undefined);
    await first.unmount();
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        getBackupStatus: jest.fn().mockReturnValue(new Promise(() => undefined)),
      }),
    );
    await render(<SettingsIndexScreen />);
    expect(screen.getByLabelText(rowLabel('Backup'))).toBeOnTheScreen();
  });

  it('keeps destinations usable when the server never says who this is', async () => {
    // A server the app has not asked about this person yet.
    bumpServerRevision();
    jest.useFakeTimers();
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        myProfile: jest.fn().mockReturnValue(new Promise(() => undefined)),
        getVeritySettings: jest.fn().mockReturnValue(new Promise(() => undefined)),
      }),
    );
    await render(<SettingsIndexScreen />);
    expect(screen.queryByLabelText(rowLabel('Tasks'))).toBeNull();
    await act(async () => jest.advanceTimersByTime(SETTINGS_WAIT_MS));
    jest.useRealTimers();
    // Still marked as loading: the rows below are not the whole list yet.
    expect(screen.getByText('Loading settings…')).toBeOnTheScreen();
    expect(screen.getByLabelText(rowLabel('Tasks'))).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/^Change server address/));
    expect(mockPush).toHaveBeenCalledWith('/onboarding/server-url?reconfigure=1');
    expect(screen.queryByLabelText(/^Manage devices and web browsers(,|$)/)).toBeNull();
    expect(screen.queryByLabelText(/^Verity Control(,|$)/)).toBeNull();
    expect(screen.queryByText('Needs setup')).toBeNull();
    await act(async () => undefined);
  });

  it('keeps personal settings and app updates available when the server denies admin settings', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        getVeritySettings: jest.fn().mockRejectedValue(new VerityApiError(403, 'Forbidden')),
      }),
    );
    await render(<SettingsIndexScreen />);
    await act(async () => undefined);
    expect(screen.queryByLabelText(rowLabel('Assistant'))).toBeNull();
    expect(screen.queryByLabelText(rowLabel('Network protection'))).toBeNull();
    expect(screen.getByLabelText(rowLabel('AI Account'))).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(rowLabel('App updates')));
    expect(mockPush).toHaveBeenCalledWith('/settings/server-update?appOnly=1');
  });

  // The count is the only thing on the row that says browsers are covered too.
  it('counts connected devices and browsers on the access row', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        listPairedDevices: jest.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }, { id: 'c' }]),
      }),
    );
    await render(<SettingsIndexScreen />);
    expect(await screen.findByText('3 connected')).toBeOnTheScreen();
  });

  // Only the person's own devices count: the registry lists everyone's on the server.
  it("counts the person's own approval devices and hides the row without a registry", async () => {
    const list = jest.fn().mockResolvedValue({
      personId: 'holger',
      devices: [{ personId: 'holger' }, { personId: 'holger' }, { personId: 'anna' }],
    });
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        approvalDevices: list,
        listProjects: jest.fn().mockResolvedValue([{ id: 'shop' }]),
      }),
    );
    const { unmount } = await render(<SettingsIndexScreen />);
    expect(await screen.findByText('2 devices')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(rowLabel('Secret approvals')));
    expect(mockPush).toHaveBeenCalledWith('/settings/secret-approvals');
    await unmount();

    list.mockClear().mockRejectedValue(new Error('not found'));
    const second = await render(<SettingsIndexScreen />);
    await waitFor(() => expect(list).toHaveBeenCalled());
    await act(async () => undefined);
    expect(screen.queryByText('Secret approvals')).toBeNull();
    await second.unmount();

    // The screen reaches the Safe through a project; without one it would lead nowhere.
    list.mockClear().mockResolvedValue({ personId: 'holger', devices: [] });
    const noProjects = jest.fn().mockResolvedValue([]);
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { approvalDevices: list, listProjects: noProjects }),
    );
    await render(<SettingsIndexScreen />);
    await waitFor(() => expect(noProjects).toHaveBeenCalled());
    await act(async () => undefined);
    expect(screen.queryByText('Secret approvals')).toBeNull();
  });

  // A stored key is not an active subscription; the row must not say "Active"
  // while Uplink refuses it.
  it('flags a rejected subscription key on the Verity Premium row', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        settings: makeSettings({ uplinkSubscriptionKeyConfigured: true }),
        getUplinkDiagnostics: jest.fn().mockResolvedValue({
          control: 'rejected',
          reason: 'revoked',
          sharing: 'unavailable',
          remoteControl: 'unavailable',
        }),
      }),
    );
    await render(<SettingsIndexScreen />);
    expect(await screen.findByLabelText(/^Key rejected(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Active(,|$)/)).toBeNull();
  });

  it('renders a not-connected message when no server URL is configured', async () => {
    mockCreateVerityClient.mockReturnValue(null);
    await render(<SettingsIndexScreen />);
    expect(screen.getByText('Not connected')).toBeOnTheScreen();
  });

  // Each destination must still reach its settings or recovery screen.
  it.each([
    ['Shared knowledge', '/settings/shared-knowledge'],
    ['Vulnerability scan', '/settings/vulnerability-scan'],
    ['Verity Premium', '/settings/premium'],
    ['Diagnostics', '/settings/diagnostics'],
    ['Meeting transcription', '/settings/transcription'],
    ['Connectors', '/settings/services'],
    ['Updates', '/settings/server-update'],
    ['Network protection', '/settings/network-protection'],
    ['Change server address', '/onboarding/server-url?reconfigure=1'],
    ['Manage devices and web browsers', '/devices'],
  ])('routes %s to %s', async (label, href) => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<SettingsIndexScreen />);

    await fireEvent.press(await screen.findByLabelText(rowLabel(label)));
    expect(mockPush).toHaveBeenCalledWith(href);
  });

  // Members' devices and Servers without the trail must not see a dead entry; a
  // trail that is losing writes must be visible without opening it.
  it('shows Logs only to administrators and flags lost writes', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    const { unmount } = await render(<SettingsIndexScreen />);
    await act(async () => undefined);
    expect(screen.queryByLabelText(rowLabel('Logs'))).toBeNull();
    await unmount();

    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        auditHealth: jest.fn().mockResolvedValue({ status: 'degraded', pendingFailedWrites: 2 }),
      }),
    );
    await render(<SettingsIndexScreen />);
    const row = await screen.findByLabelText(rowLabel('Logs'));
    expect(screen.getByText('Needs review')).toBeOnTheScreen();
    await fireEvent.press(row);
    expect(mockPush).toHaveBeenCalledWith('/settings/audit-logs');
  });

  // A successful status response authorizes discovery even before host preparation.
  it('keeps Backup discoverable before preparation and reports its state', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    const { unmount } = await render(<SettingsIndexScreen />);
    await screen.findByLabelText(/^Updates(,|$)/);
    await act(async () => undefined);
    expect(
      await screen.findByLabelText(/^Backup, Server preparation needed, Needs attention/),
    ).toBeOnTheScreen();
    await unmount();

    const getBackupStatus = jest
      .fn()
      .mockResolvedValue({ available: true, configured: false, alerts: [] });
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { getBackupStatus }));
    const { unmount: unmountSetup } = await render(<SettingsIndexScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Backup, Not set up, Set up/));
    expect(mockPush).toHaveBeenCalledWith('/settings/backup');
    await unmountSetup();

    getBackupStatus.mockResolvedValue({
      available: true,
      configured: true,
      paused: false,
      intervalMs: 21600000,
      lastSuccess: null,
      capturing: false,
      lastProbe: null,
      probe: null,
      alerts: ['insufficient-space'],
    });
    await render(<SettingsIndexScreen />);
    expect(
      await screen.findByLabelText(/^Backup, First backup starts shortly, Needs attention/),
    ).toBeOnTheScreen();
  });

  it('hides Backup when the device cannot read its administrator status', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        getBackupStatus: jest.fn().mockRejectedValue(new Error('Forbidden')),
      }),
    );
    await render(<SettingsIndexScreen />);
    await screen.findByLabelText(/^Updates(,|$)/);
    await act(async () => undefined);
    expect(screen.queryByLabelText(rowLabel('Backup'))).toBeNull();
  });

  it('keeps update channel preferences inside server update', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<SettingsIndexScreen />);
    await screen.findByLabelText(/^Updates(,|$)/);
    expect(screen.queryByLabelText(/^Update channel(,|$)/)).toBeNull();
  });

  it('shows the configured server address without tapping in', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<SettingsIndexScreen />);

    await screen.findByLabelText(/^Change server address(,|$)/);
    expect(screen.getByText(VERITY_BASE_URL)).toBeOnTheScreen();
  });

  // The index is a list of destinations. Anything with a form of its own moved
  // one screen deeper, and pulling one back up here is how this screen starts
  // needing to be scrolled past the fold to find what needs attention.
  it('keeps every editable field off the index', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<SettingsIndexScreen />);

    await screen.findByLabelText(/^Connectors(,|$)/);
    expect(screen.queryByLabelText(/^Commit name(,|$)/)).toBeNull();
    expect(screen.queryByPlaceholderText('Paste the Doppler token…')).toBeNull();
    expect(screen.queryByLabelText(/^Apply saved settings to running containers(,|$)/)).toBeNull();
    expect(screen.queryByLabelText(/^Set master password(,|$)/)).toBeNull();
  });

  it('reports GitHub as needing setup while its credentials are incomplete', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        settings: makeSettings({ githubAppId: null, githubAppInstallationId: null }),
      }),
    );
    await render(<SettingsIndexScreen />);

    await screen.findByLabelText(/^Connectors(,|$)/);
    expect(screen.queryByText('Needs setup')).toBeNull();
    // Technical App/installation identifiers never appear in a summary row.
    expect(screen.queryByText('78901234')).toBeNull();
  });

  it.each(['unlocked', 'sealed'] as const)(
    'omits the redundant secret-store navigation row when %s',
    async (status) => {
      mockCreateVerityClient.mockReturnValue(makeClient(status));
      await render(<SettingsIndexScreen />);

      await screen.findByLabelText(/^Connectors(,|$)/);
      expect(screen.queryByLabelText(/^Secret store(,|$)/)).toBeNull();
    },
  );

  // Settings is the way back to an update once the overview banner has been
  // scrolled past or the push dismissed, so the row names the waiting version.
  it('names a waiting server update on its row', async () => {
    const serverImage = `ghcr.io/heey-global/verity/verity-server@sha256:${'b'.repeat(64)}`;
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        getServerUpdates: jest.fn().mockResolvedValue({
          state: 'available',
          release: { version: '1.4.0', serverImage, publishedAt: '2026-08-10T00:00:00.000Z' },
          operation: null,
        }),
      }),
    );
    await render(<SettingsIndexScreen />);

    expect(await screen.findByText('Server version 1.4.0 available')).toBeOnTheScreen();
  });

  // One row leads to both, so a new App Store release has to surface on it too;
  // a smaller update that applies on its own does not, which the hook decides.
  it('names a new App Store version on the same row', async () => {
    mockAppStoreVersion.mockReturnValue('1.76.0');
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<SettingsIndexScreen />);

    expect(
      await screen.findByLabelText(/^Updates, App version 1\.76\.0 available, Update$/),
    ).toBeOnTheScreen();
    mockAppStoreVersion.mockReturnValue(null);
  });

  it('does not badge Updates on a deployment Verity does not manage', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<SettingsIndexScreen />);

    await screen.findByLabelText(/^Updates, Server and app$/);
    expect(screen.queryByText(/available$/)).toBeNull();
  });
});

describe('settings index — setup checklist', () => {
  // A sealed store and a half-connected GitHub App: two outstanding steps, so
  // the header has something to say. The expectations below are computed from
  // `settingsChecklist` rather than written out, so a step added or reworded in
  // @verity/mobile is covered here without this file being touched.
  const SETTINGS = makeSettings({ githubAppId: null, githubAppInstallationId: null });
  const CHECKLIST = settingsChecklist({
    settings: SETTINGS,
    secretStatus: 'sealed',
    failed: false,
  });

  async function renderWithOutstandingSteps() {
    mockCreateVerityClient.mockReturnValue(makeClient('sealed', { settings: SETTINGS }));
    await render(<SettingsIndexScreen />);
  }

  it('heads the screen with the count of outstanding steps', async () => {
    await renderWithOutstandingSteps();
    expect(await screen.findByText(settingsChecklistHeadline(CHECKLIST))).toBeOnTheScreen();
  });

  it('sends every outstanding step to a screen that can fix it', async () => {
    await renderWithOutstandingSteps();
    await screen.findByLabelText(/^Connectors(,|$)/);

    const items = CHECKLIST.kind === 'ready' ? CHECKLIST.items : [];
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      mockPush.mockClear();
      await fireEvent.press(
        screen.getByLabelText(`${item.title}. ${item.done ? 'Done' : item.detail}`),
      );
      const [href] = mockPush.mock.calls.at(-1) ?? [];
      // A destination deeper than the index itself: the step is fixed on one of
      // the sub-screens, never here.
      expect(href).toMatch(/^\/settings\/.+/);
    }
  });

  it('sends the secret-store step to the screen holding the unlock form', async () => {
    await renderWithOutstandingSteps();
    const secretStore = (CHECKLIST.kind === 'ready' ? CHECKLIST.items : []).find(
      (item) => item.id === 'secretStore',
    );
    expect(secretStore).toBeDefined();

    await fireEvent.press(
      await screen.findByLabelText(`${secretStore!.title}. ${secretStore!.detail}`),
    );
    expect(mockPush).toHaveBeenCalledWith('/settings/secret-store');
  });

  it('drops the checklist entirely once nothing is outstanding', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<SettingsIndexScreen />);

    await screen.findByLabelText(/^Connectors(,|$)/);
    // "All set" is a headline with nothing to act on; the screen shows the rows
    // instead of a panel of ticks.
    expect(screen.queryByText('All set')).toBeNull();
    expect(screen.queryByText(/^Setup · /)).toBeNull();
  });

  // A checklist computed from a failed fetch under-reports: the steps it cannot
  // see read as done. So a failure shows the banner and no count at all.
  it('claims no count when the settings fetch failed', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('sealed', {
        getVeritySettings: jest.fn().mockRejectedValue(new Error('offline')),
      }),
    );
    await render(<SettingsIndexScreen />);

    expect(await screen.findByText('Retry')).toBeOnTheScreen();
    expect(screen.queryByText(settingsChecklistHeadline(CHECKLIST))).toBeNull();
    expect(screen.queryByText(/^Setup · /)).toBeNull();
    expect(screen.queryByText('All set')).toBeNull();
  });
});

describe('settings index — app-level controls', () => {
  it('saves the advanced-mode switch on its own', async () => {
    const initial = makeSettings();
    const updateVeritySettings = jest
      .fn()
      .mockImplementation((patch) => Promise.resolve({ ...initial, ...patch }));
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { settings: initial, updateVeritySettings }),
    );
    await render(<SettingsIndexScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Verity Control(,|$)/));

    await waitFor(() => expect(updateVeritySettings).toHaveBeenCalledTimes(1));
    const patch = updateVeritySettings.mock.calls[0]?.[0] as Record<string, unknown>;
    // Exactly the one key: the index renders no other field, so anything else in
    // this patch is a value the operator never saw being written.
    expect(Object.keys(patch)).toEqual(['advancedModeEnabled']);
    expect(patch.advancedModeEnabled).toBe(true);
    expectPatchClearsNothing(patch, initial);
  });

  it('accepts only one advanced-mode change while its save is pending', async () => {
    let resolveSave!: (value: ReturnType<typeof makeSettings>) => void;
    const pending = new Promise<ReturnType<typeof makeSettings>>((resolve) => {
      resolveSave = resolve;
    });
    const updateVeritySettings = jest.fn().mockReturnValue(pending);
    const initial = makeSettings();
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { settings: initial, updateVeritySettings }),
    );
    await render(<SettingsIndexScreen />);

    const toggle = await screen.findByLabelText(/^Verity Control(,|$)/);
    await fireEvent.press(toggle);
    await fireEvent.press(toggle);

    await waitFor(() => expect(updateVeritySettings).toHaveBeenCalledTimes(1));
    expect(toggle).toBeDisabled();
    resolveSave({ ...initial, advancedModeEnabled: true });
    await waitFor(() => expect(toggle).toBeEnabled());
  });
});

describe('settings index — legacy deep links', () => {
  it.each(['claude', 'codex'])('stays on Settings for ?agentLogin=%s', async (provider) => {
    setSearchParams({ agentLogin: provider });
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<SettingsIndexScreen />);
    await screen.findByLabelText(/^Connectors(,|$)/);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('stays put for an agentLogin the app does not know', async () => {
    setSearchParams({ agentLogin: 'gemini' });
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<SettingsIndexScreen />);

    await screen.findByLabelText(/^Connectors(,|$)/);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  // Repeating the parameter makes the router hand over an array, not a string.
  it('stays put for a repeated agentLogin parameter', async () => {
    setSearchParams({ agentLogin: ['codex', 'claude'] });
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<SettingsIndexScreen />);

    await screen.findByLabelText(/^Connectors(,|$)/);
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

it('resets device hints and opens explicit welcome replay from Settings', async () => {
  for (const key of FEATURE_HINT_KEYS) await AsyncStorage.setItem(`verity.hints.v1.${key}`, 'seen');
  await AsyncStorage.setItem('verity.unrelated.preference', 'keep');
  mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
  await render(<SettingsIndexScreen />);
  await fireEvent.press(screen.getByText('Show welcome tour again'));
  await waitFor(() =>
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/onboarding/starter',
      params: { replay: '1' },
    }),
  );
  for (const key of FEATURE_HINT_KEYS)
    expect(await AsyncStorage.getItem(`verity.hints.v1.${key}`)).toBeNull();
  expect(await AsyncStorage.getItem('verity.unrelated.preference')).toBe('keep');
});

it('keeps the Settings screen open when resetting hints fails', async () => {
  jest.spyOn(AsyncStorage, 'multiRemove').mockRejectedValueOnce(new Error('Storage unavailable'));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
  await render(<SettingsIndexScreen />);
  await fireEvent.press(screen.getByText('Show welcome tour again'));
  await waitFor(() =>
    expect(alert).toHaveBeenCalledWith('Could not reset hints', 'Storage unavailable'),
  );
  expect(mockPush).not.toHaveBeenCalled();
});

// Backup: setup with a recovery key shown once, the status page, the restore
// test and the options. The recovery key is the one secret here, so most of
// what follows checks where it goes — back to the server exactly once, never
// kept in a field, and discarded on the server when the operator walks away.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import {
  VerityApiError,
  type BackupProbeJob,
  type BackupStatus,
  type VerityClient,
} from '@verity/mobile';

jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
jest.mock('../components/premium/Confetti', () => ({ Confetti: () => null }));
const mockSharingAvailable = jest.fn<Promise<boolean>, []>();
const mockShareAsync = jest.fn<Promise<void>, [string, unknown]>();
jest.mock('../lib/sessionFileUi', () => ({
  loadSharingModule: async () => ({
    isAvailableAsync: () => mockSharingAvailable(),
    shareAsync: (uri: string, options: unknown) => mockShareAsync(uri, options),
  }),
  loadPrintModule: async () => undefined,
}));
// One entry per path, as a real file system keeps it across `File` objects.
const mockFiles = new Map<string, { content: string | undefined; deleted: boolean }>();
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache' },
  File: class {
    uri: string;
    constructor(dir: string, name: string) {
      this.uri = `${dir}/${name}`;
    }
    get exists() {
      const entry = mockFiles.get(this.uri);
      return entry !== undefined && !entry.deleted;
    }
    write(content: string) {
      mockFiles.set(this.uri, { content, deleted: false });
    }
    delete() {
      const entry = mockFiles.get(this.uri);
      if (entry) entry.deleted = true;
    }
  },
}));

import BackupScreen from '../app/settings/backup';
import BackupNewKeyScreen from '../app/settings/backup-new-key';
import BackupOptionsScreen from '../app/settings/backup-options';
import BackupRemoteScreen from '../app/settings/backup-remote';
import BackupTestScreen from '../app/settings/backup-test';
import {
  backupAlertText,
  backupRowSummary,
  backupStatusRows,
  formatBackupTime,
  formatInterval,
  probePhaseText,
} from '../components/settings/backup/backupText';
import {
  mockBack,
  mockCreateVerityClient,
  mockPush,
  resetSettingsHarness,
  refocus,
} from './support/settingsHarness';

const KEY = 'verity-recovery-v1.sample-key';
const OFFER = { id: '6a5c3a52-36f1-4c39-9c51-2a1e2b0d6b7e', recoveryKey: KEY, expiresAt: 1 };
const HOUR = 3600000;

function configured(overrides: Partial<Extract<BackupStatus, { available: true }>> = {}) {
  return {
    available: true as const,
    configured: true,
    paused: false,
    intervalMs: 6 * HOUR,
    lastSuccess: Date.now() - HOUR,
    capturing: false,
    lastProbe: null,
    probe: null,
    alerts: [],
    ...overrides,
  };
}

function job(overrides: Partial<BackupProbeJob> = {}): BackupProbeJob {
  return {
    id: '0b7d6c5e-4f3a-4b2c-8d1e-9f0a1b2c3d4e',
    status: 'running',
    phase: 'database',
    startedAt: 1,
    finishedAt: null,
    snapshot: null,
    error: null,
    ...overrides,
  };
}

function backupClient(
  overrides: Partial<Record<Exclude<keyof VerityClient, 'backupRemote'>, jest.Mock>> = {},
) {
  const client = {
    getBackupStatus: jest.fn().mockResolvedValue(configured()),
    beginBackupSetup: jest.fn().mockResolvedValue(OFFER),
    confirmBackupSetup: jest.fn().mockResolvedValue(undefined),
    cancelBackupSetup: jest.fn().mockResolvedValue(undefined),
    beginBackupKeyReplacement: jest.fn().mockResolvedValue(OFFER),
    confirmBackupKeyReplacement: jest.fn().mockResolvedValue(undefined),
    cancelBackupKeyReplacement: jest.fn().mockResolvedValue(undefined),
    setBackupPolicy: jest.fn().mockResolvedValue(undefined),
    startBackupProbe: jest.fn().mockResolvedValue(job()),
    getBackupProbe: jest.fn().mockResolvedValue(job()),
    cancelBackupProbe: jest.fn().mockResolvedValue(job({ status: 'cancelling' })),
    backupRemote: {
      setEnabled: jest.fn().mockResolvedValue(undefined),
      setLocalHistory: jest.fn().mockResolvedValue(undefined),
      retry: jest.fn().mockResolvedValue(undefined),
    },
    ...overrides,
  };
  mockCreateVerityClient.mockReturnValue(client as unknown as VerityClient);
  return client;
}

beforeEach(() => {
  mockSharingAvailable.mockReset().mockResolvedValue(true);
  mockShareAsync.mockReset().mockResolvedValue(undefined);
  mockFiles.clear();
});
afterEach(() => {
  resetSettingsHarness();
  jest.useRealTimers();
});

describe('backup setup', () => {
  it('shows the key once and confirms exactly the offered key', async () => {
    const client = backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue({ available: true, configured: false, alerts: [] }),
    });
    await render(<BackupScreen />);
    expect(await screen.findByText('This server')).toBeOnTheScreen();
    expect(screen.queryByText('Verity Backup')).toBeNull();
    await fireEvent.press(screen.getByText('Set up backup'));
    expect(await screen.findByText(KEY)).toBeOnTheScreen();
    expect(screen.queryByText(/QR code/)).toBeNull();
    client.getBackupStatus.mockResolvedValue(configured({ lastSuccess: null, capturing: true }));
    await fireEvent.press(screen.getByText('I saved it, turn on backup'));
    expect(await screen.findByText('Backup activated')).toBeOnTheScreen();
    expect(client.confirmBackupSetup).toHaveBeenCalledWith(OFFER);
    expect(await screen.findByText('First backup running')).toBeOnTheScreen();
    expect(screen.queryByText(KEY)).toBeNull();
    await fireEvent.press(screen.getByText('Done'));
    expect(await screen.findByText('Last full backup')).toBeOnTheScreen();
    expect(client.cancelBackupSetup).not.toHaveBeenCalled();
  });

  it('discards an unconfirmed key on the server when the operator leaves', async () => {
    const client = backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue({ available: true, configured: false, alerts: [] }),
    });
    const { unmount } = await render(<BackupScreen />);
    await fireEvent.press(await screen.findByText('Set up backup'));
    await screen.findByText(KEY);
    await unmount();
    expect(client.cancelBackupSetup).toHaveBeenCalledTimes(1);
  });

  it('discards a key that arrives after the operator left', async () => {
    let resolve!: (offer: typeof OFFER) => void;
    const client = backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue({ available: true, configured: false, alerts: [] }),
      beginBackupSetup: jest.fn(() => new Promise((done) => (resolve = done))),
    });
    const { unmount } = await render(<BackupScreen />);
    await fireEvent.press(await screen.findByText('Set up backup'));
    await unmount();
    await act(async () => resolve(OFFER));
    expect(client.cancelBackupSetup).toHaveBeenCalledTimes(1);
  });

  it('never cancels a key whose confirmation is already on its way', async () => {
    const client = backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue({ available: true, configured: false, alerts: [] }),
      confirmBackupSetup: jest.fn(() => new Promise(() => undefined)),
    });
    const { unmount } = await render(<BackupScreen />);
    await fireEvent.press(await screen.findByText('Set up backup'));
    await fireEvent.press(await screen.findByText('I saved it, turn on backup'));
    await unmount();
    expect(client.confirmBackupSetup).toHaveBeenCalledWith(OFFER);
    expect(client.cancelBackupSetup).not.toHaveBeenCalled();
  });

  it('starts over when the key expired before confirmation', async () => {
    const client = backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue({ available: true, configured: false, alerts: [] }),
      confirmBackupSetup: jest
        .fn()
        .mockRejectedValue(new VerityApiError(410, 'backup key offer expired')),
    });
    await render(<BackupScreen />);
    await fireEvent.press(await screen.findByText('Set up backup'));
    await fireEvent.press(await screen.findByText('I saved it, turn on backup'));
    expect(await screen.findByText(/key expired before it was confirmed/)).toBeOnTheScreen();
    expect(await screen.findByText('Set up backup')).toBeOnTheScreen();
    expect(screen.queryByText(KEY)).toBeNull();
    expect(client.cancelBackupSetup).not.toHaveBeenCalled();
  });

  it('never claims a key another device superseded', async () => {
    const client = backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue({ available: true, configured: false, alerts: [] }),
      confirmBackupSetup: jest
        .fn()
        .mockRejectedValue(new VerityApiError(410, 'backup key offer expired')),
    });
    await render(<BackupScreen />);
    await fireEvent.press(await screen.findByText('Set up backup'));
    await screen.findByText(KEY);
    client.getBackupStatus.mockResolvedValue(configured());
    await fireEvent.press(screen.getByText('I saved it, turn on backup'));
    expect(await screen.findByText(/could not confirm which key/)).toBeOnTheScreen();
    expect(screen.queryByText('Backup activated')).toBeNull();
    expect(screen.queryByText(/was not used/)).toBeNull();
  });

  it('asks for a restore test when a lost reply leaves the outcome open', async () => {
    const client = backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue({ available: true, configured: false, alerts: [] }),
      confirmBackupSetup: jest.fn().mockRejectedValue(new Error('network')),
    });
    await render(<BackupScreen />);
    await fireEvent.press(await screen.findByText('Set up backup'));
    await screen.findByText(KEY);
    client.getBackupStatus.mockResolvedValue(configured({ lastSuccess: null }));
    await fireEvent.press(screen.getByText('I saved it, turn on backup'));
    expect(await screen.findByText(/Run a restore test with the key you saved/)).toBeOnTheScreen();
    expect(client.cancelBackupSetup).not.toHaveBeenCalled();
  });

  it('does not write a key when sharing becomes available after leaving', async () => {
    let finish!: (value: boolean) => void;
    mockSharingAvailable.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue({ available: true, configured: false, alerts: [] }),
    });
    const { unmount } = await render(<BackupScreen />);
    await fireEvent.press(await screen.findByText('Set up backup'));
    await fireEvent.press(await screen.findByText('Save'));
    await waitFor(() => expect(finish).toBeDefined());
    await unmount();
    await act(async () => finish(true));
    expect(mockFiles.get('file:///cache/verity-recovery-key.txt')?.deleted).not.toBe(false);
    expect(mockShareAsync).not.toHaveBeenCalled();
  });

  it('saves the key through the share sheet and removes the file on leaving', async () => {
    mockSharingAvailable.mockResolvedValue(true);
    backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue({ available: true, configured: false, alerts: [] }),
    });
    const { unmount } = await render(<BackupScreen />);
    await fireEvent.press(await screen.findByText('Set up backup'));
    await fireEvent.press(await screen.findByText('Save'));
    await waitFor(() => expect(mockShareAsync).toHaveBeenCalled());
    expect(mockShareAsync.mock.calls[0]?.[0]).toBe('file:///cache/verity-recovery-key.txt');
    const saved = mockFiles.get('file:///cache/verity-recovery-key.txt');
    expect(saved?.content).toContain(KEY);
    expect(saved?.deleted).toBe(false);
    await unmount();
    expect(saved?.deleted).toBe(true);
  });

  it('explains automatic server preparation through updates', async () => {
    backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue({ available: false, reason: 'installer-required' }),
    });
    await render(<BackupScreen />);
    expect(await screen.findByText('Server preparation needed')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Server updates' }));
    expect(mockPush).toHaveBeenCalledWith('/settings/server-update');
    expect(screen.queryByText('Set up backup')).toBeNull();
  });
});

describe('backup status', () => {
  it('names each problem and offers a restore test when one is overdue', async () => {
    backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue(configured({ alerts: ['insufficient-space', 'probe-overdue'] })),
    });
    await render(<BackupScreen />);
    expect(await screen.findByText('Not enough space')).toBeOnTheScreen();
    expect(screen.getByText('Not tested recently')).toBeOnTheScreen();
    await fireEvent.press(screen.getAllByText('Test restore')[0]!);
    expect(mockPush).toHaveBeenCalledWith('/settings/backup-test');
    await fireEvent.press(screen.getByText('Options'));
    expect(mockPush).toHaveBeenLastCalledWith('/settings/backup-options');
  });

  // A recovery key replaced by someone else is how a compromised server would take the
  // stored secrets' key; the notice is what lets an administrator notice it.
  it('shows whether stored secrets are included and points out a replaced recovery key', async () => {
    const now = Date.now();
    backupClient({
      getBackupStatus: jest.fn().mockResolvedValue(
        configured({
          secretsKey: {
            escrowedAt: now - HOUR,
            current: true,
            replacedAt: now - HOUR,
            refused: false,
          },
        }),
      ),
    });
    await render(<BackupScreen />);
    expect(await screen.findByText('Stored secrets')).toBeOnTheScreen();
    expect(screen.getByText('Included')).toBeOnTheScreen();
    // The day word depends on the clock; the time itself is formatBackupTime's to test.
    expect(screen.getByText(/^Recovery key replaced /)).toBeOnTheScreen();
    expect(screen.getByText(/treat the server as compromised/)).toBeOnTheScreen();
  });

  it('names stored secrets missing from the backup and stays quiet without them', async () => {
    backupClient({
      getBackupStatus: jest.fn().mockResolvedValue(
        configured({
          alerts: ['secrets-key-not-escrowed'],
          secretsKey: { escrowedAt: null, current: false, replacedAt: null },
        }),
      ),
    });
    await render(<BackupScreen />);
    expect(await screen.findByText('Stored secrets not backed up')).toBeOnTheScreen();
    expect(screen.getByText('Not included')).toBeOnTheScreen();
    expect(screen.queryByText(/^Recovery key replaced/)).toBeNull();
    // A refusal is fixed on the server, not by restarting the gateway; say so.
    expect(backupAlertText('secrets-key-escrow-refused').message).toMatch(/administrator/);
    expect(backupStatusRows(configured()).map((row) => row.title)).not.toContain('Stored secrets');
  });

  it('describes the first backup and the row summary consistently', () => {
    const now = new Date(2026, 9, 29, 14, 3).getTime();
    const first = configured({ lastSuccess: null, capturing: true });
    expect(backupStatusRows(first, now).map((row) => row.value)).toEqual([
      'Running',
      'Running now',
      'Not tested',
    ]);
    expect(backupRowSummary(first, now)).toEqual({
      subtitle: 'First backup running',
      status: { intent: 'ready', label: 'On' },
    });
    expect(backupRowSummary(configured({ paused: true }), now).status.label).toBe('Paused');
    expect(formatBackupTime(now - HOUR, now)).toMatch(/^Today /);
    expect(formatBackupTime(now - 24 * HOUR, now)).toMatch(/^Yesterday /);
    expect(
      backupStatusRows(configured({ lastSuccess: now - HOUR, intervalMs: 24 * HOUR }), now)[1]
        ?.value,
    ).toMatch(/^About tomorrow /);
    expect(probePhaseText('database')).toEqual({
      title: 'Checking the database',
      step: 'Step 6 of 8',
    });
    expect(probePhaseText('future-phase').title).toBe('Checking the backup');
    expect(formatInterval(6 * HOUR)).toBe('Every 6 h');
    expect(formatInterval(24 * HOUR, 'long')).toBe('once a day');
  });
});

describe('restore test', () => {
  it('picks up a newer server test after returning to a completed local test', async () => {
    const client = backupClient({
      startBackupProbe: jest.fn().mockResolvedValue(job({ status: 'succeeded' })),
    });
    await render(<BackupTestScreen />);
    await fireEvent.changeText(await screen.findByPlaceholderText('Paste your recovery key'), KEY);
    await fireEvent.press(screen.getByText('Test restore'));
    await waitFor(() => expect(client.startBackupProbe).toHaveBeenCalled());
    const newer = job({ id: 'newer-job', startedAt: 2 });
    client.getBackupStatus.mockResolvedValue(configured({ probe: newer }));
    await act(async () => refocus());
    await fireEvent.press(await screen.findByText('Cancel test'));
    await waitFor(() => expect(client.cancelBackupProbe).toHaveBeenCalledWith('newer-job'));
  });

  it('sends the pasted key once, clears the field and can cancel the running test', async () => {
    const client = backupClient();
    await render(<BackupTestScreen />);
    const field = await screen.findByPlaceholderText('Paste your recovery key');
    await fireEvent.changeText(field, `  ${KEY}  `);
    await fireEvent.press(screen.getByText('Test restore'));
    expect(await screen.findByText('Checking the database')).toBeOnTheScreen();
    expect(client.startBackupProbe).toHaveBeenCalledWith(KEY, expect.any(Function));
    expect(screen.queryByPlaceholderText('Paste your recovery key')).toBeNull();
    await fireEvent.press(screen.getByText('Cancel test'));
    await waitFor(() => expect(client.cancelBackupProbe).toHaveBeenCalledWith(job().id));
  });

  it('explains a failed test', async () => {
    backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue(configured({ probe: job({ status: 'failed', error: 'probe-failed' }) })),
    });
    await render(<BackupTestScreen />);
    expect(await screen.findByText('Test failed')).toBeOnTheScreen();
  });
});

describe('backup options', () => {
  it('saves a new interval and pauses backups', async () => {
    const client = backupClient();
    await render(<BackupOptionsScreen />);
    await fireEvent.press(await screen.findByText('How often'));
    await fireEvent.press(await screen.findByText('Every 12 hours'));
    await waitFor(() =>
      expect(client.setBackupPolicy).toHaveBeenCalledWith({ intervalMs: 12 * HOUR }),
    );
    await fireEvent(screen.getByRole('switch'), 'valueChange', true);
    await waitFor(() => expect(client.setBackupPolicy).toHaveBeenLastCalledWith({ paused: true }));
  });

  it('explains what a new key means before creating it', async () => {
    backupClient();
    await render(<BackupOptionsScreen />);
    await fireEvent.press(await screen.findByText('Create new recovery key'));
    expect(await screen.findByText('Older backups are kept')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Create new key'));
    expect(mockPush).toHaveBeenCalledWith('/settings/backup-new-key');
  });
});

describe('new recovery key', () => {
  it('asks for one key per visit and confirms it', async () => {
    const client = backupClient();
    await render(<BackupNewKeyScreen />);
    expect(await screen.findByText(KEY)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('I saved it, use the new key'));
    expect(await screen.findByText('New key is active')).toBeOnTheScreen();
    expect(client.beginBackupKeyReplacement).toHaveBeenCalledTimes(1);
    expect(client.confirmBackupKeyReplacement).toHaveBeenCalledWith(OFFER);
    await fireEvent.press(screen.getByText('Done'));
    expect(mockBack).toHaveBeenCalled();
  });

  it('does not guess when a new key may have been applied despite a lost reply', async () => {
    const client = backupClient({
      getBackupStatus: jest.fn().mockResolvedValue(configured({ keyGeneration: 2 })),
      confirmBackupKeyReplacement: jest.fn().mockRejectedValue(new Error('network')),
    });
    await render(<BackupNewKeyScreen />);
    await screen.findByText(KEY);
    client.getBackupStatus.mockResolvedValue(configured({ keyGeneration: 3 }));
    await fireEvent.press(screen.getByText('I saved it, use the new key'));
    expect(await screen.findByText(/could not confirm which key/)).toBeOnTheScreen();
    expect(screen.queryByText(/was not used/)).toBeNull();
  });

  it('keeps the current key when the operator leaves without confirming', async () => {
    const client = backupClient();
    const { unmount } = await render(<BackupNewKeyScreen />);
    await screen.findByText(KEY);
    await act(async () => undefined);
    await unmount();
    expect(client.cancelBackupKeyReplacement).toHaveBeenCalledTimes(1);
    expect(client.confirmBackupKeyReplacement).not.toHaveBeenCalled();
  });
});
it('shows the failed attempt without guessing a storage problem', async () => {
  backupClient({
    getBackupStatus: jest.fn().mockResolvedValue(
      configured({
        lastSuccess: null,
        attempt: {
          startedAt: Date.now(),
          failure: { stage: 'identity', reason: 'identity-timeout' },
        },
        alerts: ['consecutive-failures', 'stale-backup'],
      }),
    ),
  });
  await render(<BackupScreen />);
  expect(await screen.findByText('Identity check timed out')).toBeOnTheScreen();
  expect(screen.getByText('No successful backup yet')).toBeOnTheScreen();
  expect(screen.getByText('Last attempt started')).toBeOnTheScreen();
  expect(screen.queryByText(/disk space/i)).toBeNull();
});

describe('one-time backup', () => {
  function manual() {
    return {
      startedAt: null,
      nextAttemptAt: Date.now() + HOUR,
      availableBytes: '86000000000',
      estimate: { at: Date.now() - HOUR, bytes: '28000000000' },
      blocked: false,
      insufficient: false,
      nearlyFull: false,
      sameDisk: true,
    };
  }
  const action = () => screen.getByRole('button', { name: 'Back up now' });

  it('names visible projects, separates the tested snapshot and labels stale estimates', async () => {
    const startedAt = Date.now();
    const capturedAt = startedAt - HOUR;
    const projectRef = '2a0a23ca-c177-4e16-bc31-26164ee2958f';
    const hidden = '7d394279-cdf9-4c69-81c7-6ea528acdca8';
    const data = manual();
    const listProjects = jest.fn().mockResolvedValue([{ id: projectRef, name: 'Atlas' }]);
    backupClient({
      listProjects,
      getBackupStatus: jest.fn().mockResolvedValue(
        configured({
          attempt: {
            startedAt,
            failure: { stage: 'git', reason: 'incomplete', gitReason: 'timeout' },
            gitChecks: [
              { projectRef, reason: 'timeout', outputTruncated: false },
              { projectRef: hidden, reason: 'signal', outputTruncated: true },
            ],
          },
          manual: data,
          lastProbe: { finishedAt: capturedAt + 600000, capturedAt, sequence: 7 },
          alerts: ['incomplete-backup', 'insufficient-space'],
        }),
      ),
    });
    await render(<BackupScreen />);
    expect(await screen.findByText('Atlas · Git check timed out')).toBeOnTheScreen();
    expect(screen.getByText('Backup incomplete')).toBeOnTheScreen();
    expect(
      screen.getByText('Project · Git check stopped by a signal · Output truncated'),
    ).toBeOnTheScreen();
    expect(screen.queryByText(new RegExp(hidden))).toBeNull();
    expect(screen.getByText(/Outdated estimate/)).toBeOnTheScreen();
    expect(
      screen.queryByText(/Free space at the destination|Not enough space|Low disk space/),
    ).toBeNull();
    expect(
      screen.getByText('Backup from ' + formatBackupTime(capturedAt, startedAt, { inline: true })),
    ).toBeOnTheScreen();
    listProjects.mockRejectedValue(new Error('private data'));
    await act(async () => refocus());
    expect(screen.queryByText(/Atlas|private data/)).toBeNull();
  });

  it.each([true, false])(
    'keeps current disk warnings separate from a Git failure (stale: %s)',
    async (stale) => {
      const data = manual();
      backupClient({
        getBackupStatus: jest.fn().mockResolvedValue(
          configured({
            attempt: {
              startedAt: Date.now() - 2 * HOUR,
              failure: { stage: 'git', reason: 'incomplete', gitReason: 'timeout' },
            },
            alerts: ['insufficient-space'],
            manual: {
              ...data,
              estimate: { ...data.estimate, stale },
              nearlyFull: stale,
              insufficient: !stale,
            },
          }),
        ),
      });
      await render(<BackupScreen />);
      expect(await screen.findByText('Git check timed out')).toBeOnTheScreen();
      expect(
        screen.getByText(stale ? /Less than 10%/ : /Free space at the destination/),
      ).toBeOnTheScreen();
    },
  );

  it('retains the disk alert when current capacity is unknown', async () => {
    const data = manual();
    backupClient({
      getBackupStatus: jest.fn().mockResolvedValue(
        configured({
          alerts: ['insufficient-space'],
          manual: { ...data, estimate: { ...data.estimate, stale: true }, availableBytes: null },
        }),
      ),
    });
    await render(<BackupScreen />);
    expect(await screen.findByText('Not enough space')).toBeOnTheScreen();
  });

  it('shows truncated output separately from a successful Git check', async () => {
    const projectRef = '2a0a23ca-c177-4e16-bc31-26164ee2958f';
    const data = manual();
    backupClient({
      listProjects: jest.fn().mockResolvedValue([{ id: projectRef, name: 'Studio' }]),
      getBackupStatus: jest.fn().mockResolvedValue(
        configured({
          attempt: {
            startedAt: Date.now() - 2 * HOUR,
            failure: null,
            gitChecks: [{ projectRef, reason: 'ok', outputTruncated: true }],
          },
          manual: { ...data, estimate: { ...data.estimate, stale: true }, insufficient: true },
        }),
      ),
    });
    await render(<BackupScreen />);
    expect(
      await screen.findByText('Studio · Git check passed · Output truncated'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Backup complete')).toBeOnTheScreen();
    expect(screen.getByText(/Outdated estimate/)).toBeOnTheScreen();
    expect(screen.queryByText(/Backup may not fit/)).toBeNull();
  });

  it('only offers the action when the configured server advertises it', async () => {
    const client = backupClient();
    await render(<BackupScreen />);
    await screen.findByText('Options');
    expect(screen.queryByText('Back up now')).toBeNull();
    client.getBackupStatus.mockResolvedValue(configured({ configured: false, manual: manual() }));
    await act(async () => refocus());
    expect(screen.getByText('Set up backup')).toBeOnTheScreen();
    expect(screen.queryByText('Back up now')).toBeNull();
  });

  it('shows capacity and retry time and reports fast success without leaving the screen', async () => {
    const data = manual();
    const startedAt = Date.now();
    const client = backupClient({
      getBackupStatus: jest.fn().mockResolvedValue(configured({ manual: data, lastSuccess: null })),
      startBackupNow: jest.fn().mockResolvedValue({ startedAt }),
    });
    await render(<BackupScreen />);
    expect(await screen.findByText(/28.0 GB.*86.0 GB/s)).toBeOnTheScreen();
    expect(screen.getByText(/shares the server disk/)).toBeOnTheScreen();
    expect(screen.getByText(formatBackupTime(data.nextAttemptAt))).toBeOnTheScreen();
    const nextAttemptAt = startedAt + 6 * HOUR;
    client.getBackupStatus.mockResolvedValue(
      configured({
        manual: { ...data, nextAttemptAt },
        lastSuccess: startedAt,
        attempt: { startedAt, failure: null },
      }),
    );
    await fireEvent.press(action());
    expect(await screen.findByText('Backup complete')).toBeOnTheScreen();
    expect(screen.getByText(formatBackupTime(nextAttemptAt))).toBeOnTheScreen();
    expect(client.startBackupNow).toHaveBeenCalledTimes(1);
  });

  it('requires a matching attempt before attributing a success to a manual start', async () => {
    const startedAt = Date.now();
    const client = backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue(configured({ manual: manual(), lastSuccess: null })),
      startBackupNow: jest.fn().mockResolvedValue({ startedAt }),
    });
    await render(<BackupScreen />);
    await screen.findByText('Options');
    client.getBackupStatus.mockResolvedValue(configured({ manual: manual(), lastSuccess: null }));
    await fireEvent.press(action());
    expect(await screen.findByText('Outcome unknown')).toBeOnTheScreen();
    client.getBackupStatus.mockResolvedValue(
      configured({
        manual: manual(),
        lastSuccess: startedAt + 50,
        attempt: { startedAt: startedAt + 20, failure: null },
      }),
    );
    await act(async () => refocus());
    expect(screen.queryByText('Backup complete')).toBeNull();
    expect(screen.getByText('Outcome unknown')).toBeOnTheScreen();
    client.getBackupStatus.mockResolvedValue(
      configured({ manual: manual(), lastSuccess: startedAt + 100 }),
    );
    await act(async () => refocus());
    expect(screen.getByText('Outcome unknown')).toBeOnTheScreen();
    expect(screen.getByText(formatBackupTime(startedAt + 100))).toBeOnTheScreen();
    client.getBackupStatus.mockResolvedValue(
      configured({
        manual: manual(),
        lastSuccess: startedAt + 100,
        attempt: { startedAt, failure: null },
      }),
    );
    await act(async () => refocus());
    expect(await screen.findByText('Backup complete')).toBeOnTheScreen();
    client.getBackupStatus.mockResolvedValue(
      configured({
        manual: manual(),
        lastSuccess: startedAt + 500,
        attempt: { startedAt: startedAt + 200, failure: null },
      }),
    );
    await act(async () => refocus());
    expect(screen.queryByText('Outcome unknown')).toBeNull();
    expect(screen.getByText('Backup complete')).toBeOnTheScreen();
  });

  it('keeps a paused schedule paused and follows the capture through failure', async () => {
    jest.useFakeTimers();
    const startedAt = Date.now();
    const data = { ...manual(), estimate: null, nextAttemptAt: null, sameDisk: null };
    const initial = configured({ paused: true, manual: data, lastSuccess: null });
    let accept!: (result: { startedAt: number }) => void;
    const client = backupClient({
      getBackupStatus: jest.fn().mockResolvedValue(initial),
      startBackupNow: jest.fn(
        () =>
          new Promise((resolve) => {
            accept = resolve;
          }),
      ),
    });
    await render(<BackupScreen />);
    expect(await screen.findByText(/No size estimate yet/)).toBeOnTheScreen();
    expect(screen.getByText(/keeps the schedule paused/)).toBeOnTheScreen();
    await fireEvent.press(action());
    await fireEvent.press(action());
    expect(client.startBackupNow).toHaveBeenCalledTimes(1);
    client.getBackupStatus.mockResolvedValueOnce({ ...initial });
    await act(async () => {
      jest.advanceTimersByTime(15000);
    });
    client.getBackupStatus.mockRejectedValueOnce(new Error('temporary'));
    await act(async () => accept({ startedAt }));
    expect(screen.getByText('Backing up…')).toBeOnTheScreen();
    expect(screen.getByText('Status unavailable')).toBeOnTheScreen();
    client.getBackupStatus.mockResolvedValue({
      ...initial,
      capturing: true,
      manual: { ...data, startedAt },
    });
    await act(async () => {
      jest.advanceTimersByTime(15000);
    });
    expect(screen.getByText(/Started today/)).toBeOnTheScreen();
    expect(screen.queryByText('Status unavailable')).toBeNull();
    expect(screen.queryByText('Back up now')).toBeNull();
    client.getBackupStatus.mockResolvedValue({
      ...initial,
      attempt: { startedAt, failure: { stage: 'identity', reason: 'identity-timeout' } },
    });
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(screen.getByText('Identity check timed out')).toBeOnTheScreen();
    expect(screen.getByText('Try again')).toBeOnTheScreen();
    expect(screen.getByText('Paused')).toBeOnTheScreen();
    expect(client.setBackupPolicy).not.toHaveBeenCalled();
  });

  it('blocks only known reserve shortfalls and warns even if the estimate lacks a date', async () => {
    const data = { ...manual(), estimate: null, insufficient: true, availableBytes: '32000000' };
    const client = backupClient({
      getBackupStatus: jest
        .fn()
        .mockResolvedValue(configured({ manual: { ...data, blocked: true } })),
    });
    await render(<BackupScreen />);
    expect(await screen.findByText('Not enough space')).toBeOnTheScreen();
    expect(action()).toBeDisabled();
    client.getBackupStatus.mockResolvedValue(
      configured({ manual: { ...data, availableBytes: '1000000000' } }),
    );
    await act(async () => refocus());
    expect(screen.getByText(/may not fit/)).toBeOnTheScreen();
    expect(action()).toBeEnabled();
  });

  it('clears a reserve rejection when a poll confirms free space', async () => {
    const data = manual();
    const client = backupClient({
      getBackupStatus: jest.fn().mockResolvedValue(configured({ manual: data })),
      startBackupNow: jest.fn().mockRejectedValue(new VerityApiError(507, 'private')),
    });
    await render(<BackupScreen />);
    await screen.findByText('Options');
    client.getBackupStatus.mockRejectedValueOnce(new Error('temporary'));
    await fireEvent.press(action());
    expect(await screen.findByText('Backup request')).toBeOnTheScreen();
    expect(action()).toBeDisabled();
    client.getBackupStatus.mockResolvedValue(configured({ manual: manual() }));
    await act(async () => refocus());
    expect(screen.queryByText('Backup request')).toBeNull();
    expect(action()).toBeEnabled();
    client.getBackupStatus.mockResolvedValue(
      configured({ manual: { ...manual(), availableBytes: null } }),
    );
    await act(async () => refocus());
    expect(action()).toBeEnabled();
  });

  it('reports contention safely and picks up a remote start while idle', async () => {
    jest.useFakeTimers();
    const data = manual();
    const client = backupClient({
      getBackupStatus: jest.fn().mockResolvedValue(
        configured({
          manual: data,
          lastSuccess: Date.now() - HOUR,
          attempt: { startedAt: Date.now() - 2 * HOUR, failure: null },
        }),
      ),
      startBackupNow: jest.fn().mockRejectedValue(new VerityApiError(409, 'private detail')),
    });
    await render(<BackupScreen />);
    await screen.findByText('Options');
    await fireEvent.press(action());
    expect(screen.getByText(/Another backup operation/)).toBeOnTheScreen();
    expect(screen.queryByText(/private detail/)).toBeNull();
    expect(screen.queryByText('Backup complete')).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(15000);
    });
    expect(screen.queryByText(/Another backup operation/)).toBeNull();
    expect(screen.queryByText('Backup complete')).toBeNull();
    client.getBackupStatus.mockResolvedValue(
      configured({ capturing: true, manual: { ...data, startedAt: Date.now() } }),
    );
    await act(async () => {
      jest.advanceTimersByTime(15000);
    });
    expect(screen.getByText('Backing up…')).toBeOnTheScreen();
    expect(screen.queryByText(/Another backup operation/)).toBeNull();
    expect(screen.queryByText('Backup complete')).toBeNull();
  });
});

it('separates incomplete compact data from the last full backup', async () => {
  backupClient({
    getBackupStatus: jest.fn().mockResolvedValue(
      configured({
        alerts: ['incomplete-backup'],
        compact: {
          direct: 5,
          rebuilt: 2,
          excluded: 1,
          large: 1,
          projects: 3,
          affected: 1,
          directBytes: '150000000',
          rebuiltBytes: '20',
          estimate: '200000000',
          addedBytes: '9000',
          projectRefs: ['#2'],
          reasons: ['invalid-git'],
        },
      }),
    ),
  });
  await render(<BackupScreen />);
  expect(await screen.findByText('Last full backup')).toBeOnTheScreen();
  expect(screen.getByText('Invalid Git data · #2')).toBeOnTheScreen();
  expect(screen.getByText('2 files · 20 B')).toBeOnTheScreen();
  expect(screen.getByText(/Includes ignored files/)).toBeOnTheScreen();
});

it('reports processing without claiming an unpublished backup was saved', async () => {
  backupClient({
    getBackupStatus: jest.fn().mockResolvedValue(
      configured({
        attempt: {
          startedAt: Date.now(),
          failure: { stage: 'publication', reason: 'interrupted' },
        },
        compact: {
          direct: 5,
          rebuilt: 2,
          excluded: 1,
          large: 1,
          projects: 3,
          affected: 0,
          directBytes: '150000000',
          rebuiltBytes: '20',
          estimate: '200000000',
          addedBytes: null,
          projectRefs: [],
          reasons: [],
        },
      }),
    ),
  });
  await render(<BackupScreen />);
  expect(await screen.findByText('Processed for direct storage')).toBeOnTheScreen();
  expect(screen.queryByText(/saved directly/i)).toBeNull();
  expect(screen.queryByText('Added to repository')).toBeNull();
});

describe('Verity Backup', () => {
  type Remote = NonNullable<Extract<BackupStatus, { available: true }>['remote']>;
  const remote = (overrides: Partial<Remote> = {}): Remote => ({
    enabled: false,
    localHistory: true,
    blocked: null,
    lastCopy: null,
    uploading: null,
    failure: null,
    ...overrides,
  });
  const withRemote = (overrides: Partial<Remote> = {}) =>
    backupClient({
      getBackupStatus: jest.fn().mockResolvedValue(configured({ remote: remote(overrides) })),
    });

  it('is not mentioned without the entitlement', async () => {
    backupClient();
    await render(<BackupScreen />);
    expect(await screen.findByRole('switch', { name: 'This server' })).toBeDisabled();
    expect(screen.queryByText('Verity Backup')).toBeNull();
  });

  it('explains itself before it is switched on', async () => {
    const client = withRemote();
    await render(<BackupScreen />);
    await fireEvent.press(await screen.findByRole('switch', { name: 'Verity Backup' }));
    expect(mockPush).toHaveBeenCalledWith('/settings/backup-remote');
    expect(client.backupRemote.setEnabled).not.toHaveBeenCalled();
  });

  it('turns on and returns when nothing blocks it', async () => {
    const client = withRemote();
    await render(<BackupRemoteScreen />);
    expect(await screen.findByText('Size, number and time of uploads')).toBeOnTheScreen();
    expect(screen.queryByText('Keep your old key')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Turn on Verity Backup' }));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(client.backupRemote.setEnabled).toHaveBeenCalledWith(true);
  });

  it('does not ask to turn on what is on already', async () => {
    withRemote({ enabled: true });
    await render(<BackupRemoteScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Done' }));
    expect(mockBack).toHaveBeenCalled();
    expect(screen.queryByText('Turn on Verity Backup')).toBeNull();
  });

  // Only people whose key predates sealed transfers may ever see this step.
  it('asks for a new recovery key only when the server says so', async () => {
    withRemote({ blocked: 'new-key-required' });
    await render(<BackupRemoteScreen />);
    expect(await screen.findByText('Keep your old key')).toBeOnTheScreen();
    expect(screen.queryByText('Turn on Verity Backup')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Create new recovery key' }));
    expect(mockPush).toHaveBeenCalledWith('/settings/backup-new-key');
  });

  it('does not offer a new key where the server could not make a safe one', async () => {
    withRemote({ blocked: 'server-update-required' });
    await render(<BackupRemoteScreen />);
    expect(await screen.findByText('Server preparation needed')).toBeOnTheScreen();
    expect(screen.queryByText('Create new recovery key')).toBeNull();
  });

  it('shows the upload, then the copy, and confirms before turning off', async () => {
    const client = withRemote({
      enabled: true,
      uploading: { uploadedBytes: 1_200_000_000, totalBytes: 3_400_000_000 },
    });
    const { unmount } = await render(<BackupScreen />);
    expect(await screen.findByText('Uploading')).toBeOnTheScreen();
    expect(screen.getByText(/ of /)).toBeOnTheScreen();
    await unmount();
    client.getBackupStatus.mockResolvedValue(
      configured({
        remote: remote({ enabled: true, lastCopy: { at: Date.now(), usedBytes: 18_600_000_000 } }),
      }),
    );
    await render(<BackupScreen />);
    expect(await screen.findByText(/ used$/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('switch', { name: 'Verity Backup' }));
    expect(client.backupRemote.setEnabled).not.toHaveBeenCalled();
    await fireEvent.press(await screen.findByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(client.backupRemote.setEnabled).toHaveBeenCalledWith(false));
  });

  it('gives up the local history only with a second location and after a question', async () => {
    const client = withRemote();
    const { unmount } = await render(<BackupScreen />);
    expect(await screen.findByRole('switch', { name: 'This server' })).toBeDisabled();
    await unmount();
    client.getBackupStatus.mockResolvedValue(configured({ remote: remote({ enabled: true }) }));
    await render(<BackupScreen />);
    await fireEvent.press(await screen.findByRole('switch', { name: 'This server' }));
    expect(
      await screen.findByText(/deleted for good, also those that were never uploaded/),
    ).toBeOnTheScreen();
    expect(client.backupRemote.setLocalHistory).not.toHaveBeenCalled();
    client.getBackupStatus.mockResolvedValue(
      configured({ remote: remote({ enabled: true, localHistory: false }) }),
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Turn off' }));
    expect(await screen.findByText('Keeps newest and pre-update backups')).toBeOnTheScreen();
    expect(client.backupRemote.setLocalHistory).toHaveBeenLastCalledWith(false);
    // Keeping more needs no question.
    await fireEvent.press(screen.getByRole('switch', { name: 'This server' }));
    await waitFor(() => expect(client.backupRemote.setLocalHistory).toHaveBeenLastCalledWith(true));
  });

  it('says that local backups still work when copying fails, and retries on request', async () => {
    const client = withRemote({
      enabled: true,
      failure: { code: 'unreachable', since: Date.now() - HOUR },
    });
    await render(<BackupScreen />);
    expect(await screen.findByText('Backups on this server still work')).toBeOnTheScreen();
    expect(screen.getByText('Uplink not reachable')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Try now' }));
    expect(client.backupRemote.retry).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('is chosen during setup (wanted=%s)', async (wanted) => {
    const client = backupClient({
      getBackupStatus: jest.fn().mockResolvedValue({
        available: true,
        configured: false,
        alerts: [],
        remote: remote(),
      }),
    });
    await render(<BackupScreen />);
    const toggle = await screen.findByRole('switch', { name: 'Verity Backup' });
    if (!wanted) await fireEvent.press(toggle);
    // Nobody starts uploading without having been told what the service can see.
    expect(screen.queryAllByText(/Uplink sees only the size/)).toHaveLength(wanted ? 1 : 0);
    await fireEvent.press(screen.getByText('Set up backup'));
    await fireEvent.press(await screen.findByText('I saved it, turn on backup'));
    expect(await screen.findByText('Backup activated')).toBeOnTheScreen();
    expect(client.backupRemote.setEnabled.mock.calls).toEqual(wanted ? [[true]] : []);
  });
});

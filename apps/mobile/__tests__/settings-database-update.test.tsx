jest.mock('../lib/liveConnection', () => ({ subscribeLiveRefresh: () => () => undefined }));

// The Database group of the Updates screen and the maintenance screen of a PostgreSQL
// major upgrade. Verity is offline for part of the upgrade, so the screen has to read an
// unreachable server as progress, and a record that outlives its operation as the result.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { VerityApiError, type ServerDatabase, type ServerUpdateOperation } from '@verity/mobile';

jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
jest.mock('../components/settings/AppUpdateSection', () => ({ AppUpdateSection: () => null }));
jest.mock('../components/settings/ServerUpdateSection', () => ({
  ServerUpdateSection: () => null,
}));

import { DOCS_BASE_URL } from '@verity/events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Linking } from 'react-native';

import ServerUpdateScreen from '../app/settings/server-update';
import { POSTGRES_UPGRADE_GUIDE_PATH } from '../components/settings/PostgresUpgradeOverlay';
import {
  makeClient,
  mockCreateVerityClient,
  mockPush,
  refocus,
  resetSettingsHarness,
} from './support/settingsHarness';

const ID = '0b6f1d6e-7f3a-4c55-9a51-2f1a3c4d5e6f';
const KEY = 'postgres-upgrade-1';
const SERVER = `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`;
const on18: ServerDatabase = {
  running: { major: 18, version: '18.7' },
  maintainedVersion: '18.7',
  upToDate: true,
  support: 'supported',
  offer: { toMajor: 19 },
  upgrade: null,
  backup: true,
  preparation: null,
};
const operation = (
  phase: ServerUpdateOperation['phase'],
  state: ServerUpdateOperation['state'],
): ServerUpdateOperation =>
  ({
    updateId: ID,
    state,
    phase,
    step: 1,
    totalSteps: 16,
    generation: 3,
    previousDigest: SERVER,
    targetDigest: SERVER,
    failureCode: null,
    startedAt: '2026-12-05T08:00:00.000Z',
    updatedAt: '2026-12-05T08:00:00.000Z',
  }) as ServerUpdateOperation;
const upgrade = (phase: string, failure: string | null = null) => ({
  updateId: ID,
  fromMajor: 18,
  toMajor: 19,
  phase,
  failure,
  updatedAt: '2026-12-05T08:00:00.000Z',
});
/** What the Server answers once the Updater has the request. */
const accepted = (op: ServerUpdateOperation) => ({ operation: op, preparation: null });
const preparation = (change: Partial<NonNullable<ServerDatabase['preparation']>> = {}) => ({
  idempotencyKey: KEY,
  toMajor: 19,
  state: 'backing-up' as const,
  backup: null,
  failure: null,
  updateId: null,
  updatedAt: '2026-12-05T08:00:00.000Z',
  ...change,
});
const updates = (op: ServerUpdateOperation | null) => ({
  state: 'up-to-date',
  operation: op,
});

afterEach(() => {
  resetSettingsHarness();
  jest.restoreAllMocks();
});

async function open(overrides: Parameters<typeof makeClient>[1]) {
  const client = makeClient('unlocked', overrides);
  mockCreateVerityClient.mockReturnValue(client);
  await render(<ServerUpdateScreen />);
  return client;
}

describe('the Database group', () => {
  it('explains why Git prevented an upgrade and links to backup details', async () => {
    await open({
      getServerDatabase: jest.fn().mockResolvedValue({
        ...on18,
        preparation: preparation({
          state: 'failed',
          failure: 'backup-failed',
          diagnostic: { stage: 'git', reason: 'incomplete', gitReason: 'missing' },
        }),
      }),
    });
    expect(await screen.findByText(/Git is missing on the server/)).toBeOnTheScreen();
    expect(screen.getByText('Retry with backup')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('View backup details'));
    expect(mockPush).toHaveBeenCalledWith('/settings/backup');
  });

  it('is absent on a server without an Updater', async () => {
    const client = await open({});
    await waitFor(() => expect(client.getServerDatabase).toHaveBeenCalled());
    expect(screen.queryByText('PostgreSQL')).toBeNull();
  });

  // Patch releases come with Server updates; a separate install button would do nothing.
  it('shows the running version and offers only the major upgrade', async () => {
    await open({ getServerDatabase: jest.fn().mockResolvedValue(on18) });
    expect(await screen.findByText('Version 18.7')).toBeTruthy();
    expect(
      screen.getByText('Security fixes are installed with Verity Server updates.'),
    ).toBeTruthy();
    expect(screen.getByText('PostgreSQL 19 available')).toBeTruthy();
    expect(screen.queryByText(/^Install/)).toBeNull();
  });

  // The app updates most often and on its own, so it leads; the database
  // depends on the server and follows it.
  it('comes last, after the app and the server', async () => {
    await open({ getServerDatabase: jest.fn().mockResolvedValue(on18) });
    await screen.findByText('Version 18.7');
    const groups = ['App', 'Server', 'Database'];
    const headers = screen.getAllByRole('header').map((header) => header.props.children);
    expect(headers.filter((title) => groups.includes(title))).toEqual(groups);
  });

  it('names the version a host that is behind receives with the next Server update', async () => {
    await open({
      getServerDatabase: jest.fn().mockResolvedValue({
        ...on18,
        running: { major: 18, version: '18.6' },
        upToDate: false,
        offer: null,
      }),
    });
    expect(
      await screen.findByText('18.7 is installed with the next Verity Server update.'),
    ).toBeTruthy();
    expect(screen.queryByText('Upgrade')).toBeNull();
  });
});

describe('a major upgrade started from the app', () => {
  it('asks first, then reads an unreachable Verity as the transfer', async () => {
    const requestPostgresUpgrade = jest
      .fn()
      .mockResolvedValue(accepted(operation('requested', 'preparing')));
    const client = await open({
      getServerDatabase: jest.fn().mockResolvedValue(on18),
      getServerUpdates: jest.fn().mockResolvedValue(updates(null)),
      requestPostgresUpgrade,
    });
    await fireEvent.press(await screen.findByText('Upgrade'));
    expect(await screen.findByText('Upgrade to PostgreSQL 19?')).toBeTruthy();
    expect(requestPostgresUpgrade).not.toHaveBeenCalled();
    // From here on the gateway answers 503 for the whole window.
    (client.getServerUpdates as jest.Mock).mockRejectedValue(new Error('503'));
    await fireEvent.press(screen.getByText('Start upgrade'));
    expect(await screen.findByText('Upgrading database')).toBeTruthy();
    expect(requestPostgresUpgrade).toHaveBeenCalledWith(expect.objectContaining({ toMajor: 19 }));
    expect(screen.getByText('PostgreSQL 18 → 19')).toBeTruthy();
    expect(screen.getByLabelText('Phase 3 of 4: Transfer data')).toBeTruthy();
  });

  // The operation completes either way: the Server image is the same on both sides.
  it('reports a put-back upgrade with its reason, though the operation completed', async () => {
    const getServerDatabase = jest
      .fn()
      .mockResolvedValueOnce(on18)
      .mockResolvedValue({ ...on18, upgrade: upgrade('reverted', 'the copy differs') });
    await open({
      getServerDatabase,
      getServerUpdates: jest.fn().mockResolvedValue(updates(operation('completed', 'completed'))),
      requestPostgresUpgrade: jest
        .fn()
        .mockResolvedValue(accepted(operation('requested', 'preparing'))),
    });
    await fireEvent.press(await screen.findByText('Upgrade'));
    await fireEvent.press(await screen.findByText('Start upgrade'));
    expect(await screen.findByText('Upgrade did not finish')).toBeTruthy();
    expect(
      screen.getByText('Verity is running on PostgreSQL 18 again. Your data is unchanged.'),
    ).toBeTruthy();
    expect(screen.getByText('the copy differs')).toBeTruthy();
    await fireEvent.press(screen.getByText('Back to Verity'));
    await waitFor(() => expect(screen.queryByText('Upgrade did not finish')).toBeNull());
    // The card keeps the reason after the maintenance screen is gone.
    expect(await screen.findByText('The upgrade to PostgreSQL 19 did not finish')).toBeTruthy();
  });

  it('closes the maintenance screen once the upgrade was kept', async () => {
    const getServerDatabase = jest
      .fn()
      .mockResolvedValueOnce(on18)
      .mockResolvedValue({
        ...on18,
        running: { major: 19, version: '19.0' },
        maintainedVersion: '19.0',
        offer: null,
        upgrade: upgrade('released'),
      });
    await open({
      getServerDatabase,
      getServerUpdates: jest.fn().mockResolvedValue(updates(operation('completed', 'completed'))),
      requestPostgresUpgrade: jest
        .fn()
        .mockResolvedValue(accepted(operation('requested', 'preparing'))),
    });
    await fireEvent.press(await screen.findByText('Upgrade'));
    await fireEvent.press(await screen.findByText('Start upgrade'));
    expect(await screen.findByText('Version 19.0')).toBeTruthy();
    expect(screen.queryByText('Upgrading database')).toBeNull();
  });
});

describe('the maintenance window', () => {
  // Every status read fails while the gateway is in maintenance, refocus included.
  it('keeps the maintenance screen when the database status cannot be read', async () => {
    const getServerDatabase = jest
      .fn()
      .mockResolvedValueOnce(on18)
      .mockRejectedValue(new Error('503'));
    await open({
      getServerDatabase,
      getServerUpdates: jest.fn().mockRejectedValue(new Error('503')),
      requestPostgresUpgrade: jest
        .fn()
        .mockResolvedValue(accepted(operation('requested', 'preparing'))),
    });
    await fireEvent.press(await screen.findByText('Upgrade'));
    await fireEvent.press(await screen.findByText('Start upgrade'));
    expect(await screen.findByText('Upgrading database')).toBeTruthy();
    await act(async () => refocus());
    await waitFor(() => expect(screen.queryByText('PostgreSQL 19 available')).toBeNull());
    expect(screen.getByText('Upgrading database')).toBeTruthy();
  });
});

describe('an upgrade whose record does not settle', () => {
  afterEach(() => jest.useRealTimers());

  // Without a bound the screen would cover the app until it is killed, while a fresh
  // launch shows the same server state on the card.
  it('stops waiting and says the database needs settling', async () => {
    jest.useFakeTimers();
    const getServerDatabase = jest
      .fn()
      .mockResolvedValueOnce(on18)
      .mockResolvedValue({ ...on18, offer: null, upgrade: upgrade('reverting', 'docker gone') });
    await open({
      getServerDatabase,
      getServerUpdates: jest.fn().mockResolvedValue(updates(operation('completed', 'completed'))),
      requestPostgresUpgrade: jest
        .fn()
        .mockResolvedValue(accepted(operation('requested', 'preparing'))),
    });
    await fireEvent.press(await screen.findByText('Upgrade'));
    await fireEvent.press(await screen.findByText('Start upgrade'));
    expect(await screen.findByText('Upgrading database')).toBeTruthy();
    for (let poll = 0; poll < 20; poll += 1)
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3_000);
      });
    expect(await screen.findByText('Upgrade did not finish')).toBeTruthy();
    expect(screen.getByText(/has to settle the database/)).toBeTruthy();
    expect(screen.queryByText('Try again')).toBeNull();
    expect(screen.getByText('Operations guide')).toBeTruthy();
  });
});

describe('reopening the app', () => {
  it('shows the maintenance screen of an upgrade still in progress', async () => {
    await open({
      getServerDatabase: jest.fn().mockResolvedValue({ ...on18, upgrade: upgrade('switched') }),
      getServerUpdates: jest
        .fn()
        .mockResolvedValue(updates(operation('checking-candidate', 'activating'))),
    });
    expect(await screen.findByText('Upgrading database')).toBeTruthy();
  });

  // A failed preparation leaves the record at `requested` for good.
  it('does not resurrect an upgrade whose preparation failed', async () => {
    const getServerUpdates = jest.fn().mockResolvedValue(updates(operation('failed', 'failed')));
    await open({
      getServerDatabase: jest.fn().mockResolvedValue({ ...on18, upgrade: upgrade('requested') }),
      getServerUpdates,
    });
    expect(await screen.findByText('PostgreSQL 19 available')).toBeTruthy();
    await waitFor(() => expect(getServerUpdates).toHaveBeenCalled());
    // Neither screen of the maintenance overlay: it would cover the app on every visit.
    await expect(
      screen.findByText(/Upgrading database|Upgrade did not finish/, {}, { timeout: 1500 }),
    ).rejects.toThrow();
  });

  // An interrupted revert leaves the record mid-upgrade after its operation ended.
  it('shows an unfinished upgrade on the card instead of covering the app', async () => {
    await open({
      getServerDatabase: jest
        .fn()
        .mockResolvedValue({ ...on18, offer: null, upgrade: upgrade('reverting') }),
      getServerUpdates: jest
        .fn()
        .mockResolvedValue(updates(operation('rolled-back', 'rolled-back'))),
    });
    expect(await screen.findByText('The upgrade to PostgreSQL 19 stopped unfinished')).toBeTruthy();
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await fireEvent.press(screen.getByText('Operations guide'));
    expect(openURL).toHaveBeenCalledWith(`${DOCS_BASE_URL}${POSTGRES_UPGRADE_GUIDE_PATH}`);
    await expect(
      screen.findByText(/Upgrading database|Upgrade did not finish/, {}, { timeout: 1500 }),
    ).rejects.toThrow();
  });
});

describe('trying again', () => {
  it('says so when the release no longer offers the upgrade', async () => {
    const getServerDatabase = jest
      .fn()
      .mockResolvedValueOnce(on18)
      .mockResolvedValue({ ...on18, offer: null, upgrade: upgrade('reverted', 'copy differs') });
    await open({
      getServerDatabase,
      getServerUpdates: jest.fn().mockResolvedValue(updates(operation('completed', 'completed'))),
      requestPostgresUpgrade: jest
        .fn()
        .mockResolvedValue(accepted(operation('requested', 'preparing'))),
    });
    await fireEvent.press(await screen.findByText('Upgrade'));
    await fireEvent.press(await screen.findByText('Start upgrade'));
    await fireEvent.press(await screen.findByText('Try again'));
    expect(await screen.findByText('This upgrade is not offered right now.')).toBeTruthy();
    expect(screen.queryByText('Upgrade to PostgreSQL 19?')).toBeNull();
  });
});

describe('the backup before an upgrade', () => {
  /** Starts the upgrade from the card; the Server answers while it takes the backup. */
  async function startWithBackup(getServerDatabase: jest.Mock) {
    const requestPostgresUpgrade = jest
      .fn()
      .mockImplementation(({ idempotencyKey }) =>
        Promise.resolve({ operation: null, preparation: preparation({ idempotencyKey }) }),
      );
    const client = await open({
      getServerDatabase,
      getServerUpdates: jest.fn().mockResolvedValue(updates(null)),
      requestPostgresUpgrade,
    });
    await fireEvent.press(await screen.findByText('Upgrade'));
    expect(await screen.findByText(/Verity creates a fresh encrypted backup first/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Start upgrade'));
    expect(await screen.findByText('Creating backup')).toBeTruthy();
    // The sheet promised a backup; the Server is held to it.
    expect(requestPostgresUpgrade).toHaveBeenCalledWith(
      expect.objectContaining({ withoutBackup: false }),
    );
    const key = (requestPostgresUpgrade.mock.calls[0]![0] as { idempotencyKey: string })
      .idempotencyKey;
    return { client, requestPostgresUpgrade, key };
  }

  it('shows the backup as the first step while Verity stays online', async () => {
    const getServerDatabase = jest.fn().mockResolvedValue(on18);
    const { client, key } = await startWithBackup(getServerDatabase);
    expect(screen.getByLabelText('Phase 1 of 4: Backup')).toBeTruthy();
    expect(screen.getByText('Verity stays online while the encrypted backup runs.')).toBeTruthy();
    // The Server hands over once the backup is committed; the operation takes it from there.
    getServerDatabase.mockResolvedValue({
      ...on18,
      preparation: preparation({ idempotencyKey: key, state: 'handed-over', updateId: ID }),
    });
    (client.getServerUpdates as jest.Mock).mockResolvedValue(
      updates(operation('pulling', 'preparing')),
    );
    expect(await screen.findByText('Upgrading database', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByLabelText('Phase 2 of 4: Download')).toBeTruthy();
  });

  it('offers going on without a backup after it failed, and nothing else', async () => {
    const getServerDatabase = jest.fn().mockResolvedValue(on18);
    const { requestPostgresUpgrade, key } = await startWithBackup(getServerDatabase);
    getServerDatabase.mockResolvedValue({
      ...on18,
      preparation: preparation({
        idempotencyKey: key,
        state: 'failed',
        failure: 'backup-failed',
        diagnostic: { stage: 'identity', reason: 'identity-timeout' },
      }),
    });
    expect(await screen.findByText('Backup failed', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText('Identity check timed out')).toBeTruthy();
    expect(screen.getByText(/Verity is still running on PostgreSQL 18/)).toBeTruthy();
    requestPostgresUpgrade.mockResolvedValue(accepted(operation('requested', 'preparing')));
    await fireEvent.press(screen.getByText('Upgrade without backup'));
    await waitFor(() =>
      expect(requestPostgresUpgrade).toHaveBeenLastCalledWith({
        idempotencyKey: key,
        toMajor: 19,
        withoutBackup: true,
      }),
    );
    expect(await screen.findByText('Upgrading database')).toBeTruthy();
  });

  it('closes on Cancel after a failed backup without starting anything', async () => {
    const getServerDatabase = jest.fn().mockResolvedValue(on18);
    const { requestPostgresUpgrade, key } = await startWithBackup(getServerDatabase);
    getServerDatabase.mockResolvedValue({
      ...on18,
      preparation: preparation({ idempotencyKey: key, state: 'failed', failure: 'backup-failed' }),
    });
    await fireEvent.press(await screen.findByText('Cancel', {}, { timeout: 5000 }));
    await waitFor(() => expect(screen.queryByText('Backup failed')).toBeNull());
    expect(requestPostgresUpgrade).toHaveBeenCalledTimes(1);
  });

  it('lets the user back into Verity while the backup runs, without reopening', async () => {
    const getServerDatabase = jest.fn().mockResolvedValue(on18);
    const { key } = await startWithBackup(getServerDatabase);
    getServerDatabase.mockResolvedValue({
      ...on18,
      preparation: preparation({ idempotencyKey: key }),
    });
    await fireEvent.press(screen.getByText('Back to Verity'));
    await waitFor(() => expect(screen.queryByText('Creating backup')).toBeNull());
    await waitFor(() => expect(getServerDatabase.mock.calls.length).toBeGreaterThan(2));
    await expect(screen.findByText('Creating backup', {}, { timeout: 1500 })).rejects.toThrow();
    // Leaving Settings and coming back mounts the screen anew; it stays closed, and the
    // card says the backup runs instead of offering a second start.
    await screen.unmount();
    await render(<ServerUpdateScreen />);
    expect(await screen.findByText('Backing up for PostgreSQL 19')).toBeTruthy();
    expect(screen.queryByText('PostgreSQL 19 available')).toBeNull();
    await expect(screen.findByText('Creating backup', {}, { timeout: 1500 })).rejects.toThrow();
  });

  it('says on the card when a backup left in the background failed', async () => {
    const getServerDatabase = jest.fn().mockResolvedValue(on18);
    const { key } = await startWithBackup(getServerDatabase);
    getServerDatabase.mockResolvedValue({
      ...on18,
      preparation: preparation({ idempotencyKey: key, state: 'failed', failure: 'backup-failed' }),
    });
    await fireEvent.press(screen.getByText('Back to Verity'));
    expect(await screen.findByText('The upgrade to PostgreSQL 19 did not start')).toBeTruthy();
    expect(screen.getByText(/The backup failed, so nothing was changed/)).toBeTruthy();
  });

  it('reads Verity going offline during the backup as the transfer', async () => {
    const getServerDatabase = jest.fn().mockResolvedValue(on18);
    const { client } = await startWithBackup(getServerDatabase);
    getServerDatabase.mockRejectedValue(new Error('503'));
    (client.getServerUpdates as jest.Mock).mockRejectedValue(new Error('503'));
    expect(await screen.findByText('Upgrading database', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByLabelText('Phase 3 of 4: Transfer data')).toBeTruthy();
    // It may also be the device's own network: the screen can still be left.
    expect(screen.getByText('Back to Verity')).toBeTruthy();
  });

  it('follows the Updater when the Server forgot its record across the restart', async () => {
    const getServerDatabase = jest.fn().mockResolvedValue(on18);
    const { client } = await startWithBackup(getServerDatabase);
    getServerDatabase.mockResolvedValue({
      ...on18,
      preparation: null,
      upgrade: { ...upgrade('staging'), updatedAt: new Date().toISOString() },
    });
    (client.getServerUpdates as jest.Mock).mockResolvedValue(
      updates(operation('pulling', 'preparing')),
    );
    expect(await screen.findByText('Upgrading database', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText('Upgrade did not finish')).toBeNull();
  });

  it('says so when backups were paused after the sheet promised one', async () => {
    await open({
      getServerDatabase: jest.fn().mockResolvedValue(on18),
      getServerUpdates: jest.fn().mockResolvedValue(updates(null)),
      requestPostgresUpgrade: jest
        .fn()
        .mockRejectedValue(new VerityApiError(409, 'backup-unavailable')),
    });
    await fireEvent.press(await screen.findByText('Upgrade'));
    await fireEvent.press(await screen.findByText('Start upgrade'));
    expect(
      await screen.findByText(/Backups were turned off or paused in the meantime/),
    ).toBeTruthy();
  });

  it('does not take an attempt put back just before for this one', async () => {
    jest.useFakeTimers();
    try {
      const getServerDatabase = jest.fn().mockResolvedValue(on18);
      await startWithBackup(getServerDatabase);
      getServerDatabase.mockResolvedValue({
        ...on18,
        preparation: null,
        upgrade: {
          ...upgrade('reverted', 'copy differs'),
          updatedAt: new Date(Date.now() - 60_000).toISOString(),
        },
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3_000);
      });
      expect(screen.getByText('Creating backup')).toBeTruthy();
      expect(screen.queryByText('copy differs')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('warns before an upgrade that takes no backup', async () => {
    const requestPostgresUpgrade = jest
      .fn()
      .mockResolvedValue(accepted(operation('requested', 'preparing')));
    await open({
      getServerDatabase: jest.fn().mockResolvedValue({ ...on18, backup: false }),
      getServerUpdates: jest.fn().mockResolvedValue(updates(null)),
      requestPostgresUpgrade,
    });
    await fireEvent.press(await screen.findByText('Upgrade'));
    expect(
      await screen.findByText(/No backup will be created. Backups are either off or paused./),
    ).toBeTruthy();
    await fireEvent.press(screen.getByText('Upgrade without backup'));
    await waitFor(() => expect(requestPostgresUpgrade).toHaveBeenCalled());
    // The Server records it as unbacked by itself; the flag is for a failed backup only.
    expect(requestPostgresUpgrade.mock.calls[0]![0]).not.toHaveProperty('withoutBackup');
  });

  it('shows a backup still running when the app is opened again', async () => {
    await open({
      getServerDatabase: jest.fn().mockResolvedValue({ ...on18, preparation: preparation() }),
      getServerUpdates: jest.fn().mockResolvedValue(updates(null)),
    });
    expect(await screen.findByText('Creating backup')).toBeTruthy();
  });
});

describe('a backup whose record disappears', () => {
  afterEach(() => jest.useRealTimers());

  // Verity serves throughout the backup, so nothing else would ever end the wait.
  it('stops waiting and says nothing was changed', async () => {
    jest.useFakeTimers();
    await open({
      getServerDatabase: jest.fn().mockResolvedValue(on18),
      getServerUpdates: jest.fn().mockResolvedValue(updates(null)),
      requestPostgresUpgrade: jest.fn().mockResolvedValue({
        operation: null,
        preparation: preparation(),
      }),
    });
    await fireEvent.press(await screen.findByText('Upgrade'));
    await fireEvent.press(await screen.findByText('Start upgrade'));
    expect(await screen.findByText('Creating backup')).toBeTruthy();
    for (let poll = 0; poll < 20; poll += 1)
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3_000);
      });
    expect(await screen.findByText('Upgrade did not finish')).toBeTruthy();
    expect(screen.getByText(/Nothing was changed/)).toBeTruthy();
  });
});

describe('the operations guide', () => {
  // The app sends administrators there when an upgrade needs settling by hand; a moved or
  // renamed guide would leave them on a 404 exactly when they need it.
  it('exists where the app links to it', () => {
    expect(POSTGRES_UPGRADE_GUIDE_PATH).toMatch(/^docs\/.+\.md$/);
    expect(existsSync(join(__dirname, '..', '..', '..', POSTGRES_UPGRADE_GUIDE_PATH))).toBe(true);
  });
});

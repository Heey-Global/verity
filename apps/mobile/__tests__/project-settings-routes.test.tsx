import { useFocusEffect } from 'expo-router';
// The project settings routes (app/project/[id]/settings/*): the index that
// routes to them, and each screen's own behaviour. They mirror the Verity
// settings routes — same scaffold, same row furniture, same module mocks — so
// the harness is the one the Verity settings suites share, plus a project.
//
// What is worth guarding here is that every row on the index reaches a screen
// that can act on it, that the Sandbox screen shows one honest state with
// the one action that answers it, and that a choice made on a screen lands on
// the server as exactly the PATCH the server expects.
import type { ProjectDetail } from '@verity/mobile';
import { Alert, Linking } from 'react-native';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';

jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
let mockNewDesignChoice = false;
jest.mock('../lib/homePreferences', () => ({
  useNewDesignChoice: () => mockNewDesignChoice,
}));

import { getVerityBaseUrl } from '../lib/client';
import { useOverviewStore } from '../lib/overviewTopics';
import ProjectSettingsIndexScreen from '../app/project/[id]/settings/index';
import ProjectSandboxScreen from '../app/project/[id]/settings/sandbox';
import ProjectNetworkScreen from '../app/project/[id]/settings/network';
import ProjectServicesScreen from '../app/project/[id]/settings/services';
import ProjectRepositoryScreen from '../app/project/[id]/settings/repository';
import ProjectModelScreen from '../app/project/[id]/settings/model';
import {
  forgejoConnections,
  healthWithRebuild,
  makeClient,
  makeDetail,
} from './support/projectHarness';
import {
  mockCreateVerityClient,
  mockDismissTo,
  mockPush,
  mockReplace,
  refocus,
  resetSettingsHarness,
  setSearchParams,
} from './support/settingsHarness';

// A row is announced with its subtitle and status after the title, so find it
// by the title its spoken label starts with.
const rowLabel = (title: string) =>
  new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(,|$)`);

beforeEach(() => {
  mockNewDesignChoice = false;
  setSearchParams({ id: 'p/1' });
});

afterEach(() => {
  resetSettingsHarness();
  jest.restoreAllMocks();
});

it('cleans up the previous focus effect before refocusing and unmounting', async () => {
  // A refocus that drops the previous cleanup leaves polling intervals alive
  // after unmount, so every assertion passes while Jest never exits.
  const cleanup = jest.fn();
  const effect = jest.fn(() => cleanup);
  const view = await renderHook(() => useFocusEffect(effect));
  expect(effect).toHaveBeenCalledTimes(1);
  await act(() => refocus());
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(effect).toHaveBeenCalledTimes(2);
  await view.unmount();
  expect(cleanup).toHaveBeenCalledTimes(2);
});

it('opens project network settings and routes administrators to the scoped global logs', async () => {
  const client = Object.assign(makeClient(), {
    getProjectEgress: jest.fn().mockResolvedValue({
      revision: 0,
      requests: {},
      grants: [],
      protection: 'unavailable',
      sandboxProtection: 'unknown',
    }),
    projectNetworkActivity: jest.fn().mockResolvedValue({ events: [], nextBefore: null }),
  });
  mockCreateVerityClient.mockReturnValue(client);
  await render(<ProjectNetworkScreen />);
  await screen.findByText('Unavailable');
  expect(client.getProjectEgress).toHaveBeenCalledWith('p/1', true);
  await fireEvent.press(screen.getByText('Show all in Logs'));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/settings/audit-logs',
    params: { category: 'network', projectId: 'p/1' },
  });
});

describe('project settings index — destinations', () => {
  it.each(['local', 'control_plane'] as const)(
    'hides the scan destination for %s',
    async (kind) => {
      const detail = makeDetail();
      mockCreateVerityClient.mockReturnValue(
        makeClient({
          detail: { ...detail, project: { ...detail.project, kind } },
        }),
      );
      await render(<ProjectSettingsIndexScreen />);
      await screen.findByLabelText(rowLabel('Sandbox'));
      expect(screen.queryByLabelText(rowLabel('Vulnerability scan'))).toBeNull();
      expect(screen.queryByText('Security')).toBeNull();
      // A manager keeps destination decisions for every project kind.
      expect(screen.getByLabelText(rowLabel('Network'))).toBeTruthy();
    },
  );
  // Each row opens its project-specific destination directly.
  it.each([
    ['Vulnerability scan', '/project/[id]/vulnerability-scan'],
    ['Project knowledge', '/project/[id]/knowledge'],
    ['Sandbox', '/project/[id]/settings/sandbox'],
    ['Network', '/project/[id]/settings/network'],
    ['Agents', '/project/[id]/settings/model'],
  ])('routes %s to %s', async (label, pathname) => {
    mockCreateVerityClient.mockReturnValue(makeClient());
    await render(<ProjectSettingsIndexScreen />);

    await fireEvent.press(await screen.findByLabelText(rowLabel(label)));
    expect(mockPush).toHaveBeenCalledWith({ pathname, params: { id: 'p/1' } });
  });

  it.each(['doppler', 'drive', 'mcp'] as const)(
    'opens %s directly from the project overview',
    async (section) => {
      mockCreateVerityClient.mockReturnValue(
        makeClient({ listHttpMcpConnections: jest.fn().mockResolvedValue([{ id: 'mcp-one' }]) }),
      );
      await render(<ProjectSettingsIndexScreen />);

      const label = section === 'drive' ? 'Google Drive' : section === 'mcp' ? 'MCP' : 'Doppler';
      await fireEvent.press(await screen.findByLabelText(rowLabel(label)));
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/project/[id]/settings/services',
        params: { id: 'p/1', section },
      });
    },
  );

  it('hides disconnected services but keeps discovery available', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        getVeritySettings: jest.fn().mockResolvedValue(null),
        getGoogleDriveConnection: jest.fn().mockResolvedValue({ connected: false }),
        listHttpMcpConnections: jest.fn().mockResolvedValue([]),
        doppler: { listConnections: jest.fn().mockResolvedValue([]) },
      }),
    );
    await render(<ProjectSettingsIndexScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Add connection(,|$)/));
    expect(mockPush).toHaveBeenCalledWith('/settings/services');
    expect(screen.queryByLabelText(/^Doppler(,|$)/)).toBeNull();
    expect(screen.queryByLabelText(/^Google Drive(,|$)/)).toBeNull();
    expect(screen.queryByLabelText(/^MCP(,|$)/)).toBeNull();
  });

  it('leaves description editing on the project page', async () => {
    mockNewDesignChoice = true;
    const detail = { ...makeDetail({ description: 'Old line' }), viewer: { canManage: true } };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail }));
    await render(<ProjectSettingsIndexScreen />);
    await screen.findByLabelText(rowLabel('Sandbox'));
    expect(screen.queryByLabelText(rowLabel('Description'))).toBeNull();
    expect(screen.queryByText('Old line')).toBeNull();
  });

  it.each([
    [false, undefined],
    [true, undefined],
    [false, { canManage: true }],
  ] as const)(
    'keeps description editing with preview %s and viewer %s',
    async (preview, viewer) => {
      mockNewDesignChoice = preview;
      const detail = { ...makeDetail({ description: 'Old line' }), viewer };
      const updateProjectSettings = jest
        .fn()
        .mockResolvedValue({ ...detail.settings, description: 'Agent workspace' });
      const updateProjectProfile = jest.fn().mockResolvedValue({ description: 'Agent workspace' });
      const client = { detail, updateProjectSettings, updateProjectProfile };
      mockCreateVerityClient.mockReturnValue(makeClient(client));
      const prompt = jest
        .spyOn(Alert, 'prompt')
        .mockImplementation((_title, _message, callback) => {
          (callback as (value: string) => void)('Agent workspace');
        });
      await render(<ProjectSettingsIndexScreen />);
      await fireEvent.press(await screen.findByLabelText(/^Description, Old line/));
      expect(prompt.mock.calls[0]?.[4]).toBe('Old line');
      // Managers save through the profile route; only a server without it (no
      // `viewer`) takes the description through the administrator's settings.
      const route = viewer === undefined ? updateProjectSettings : updateProjectProfile;
      await waitFor(() =>
        expect(route).toHaveBeenCalledWith('p/1', { description: 'Agent workspace' }),
      );
      expect(await screen.findByText('Agent workspace')).toBeOnTheScreen();
    },
  );

  it('shows the sandbox state and default model without GitHub details', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: makeDetail({ defaultModel: 'codex/default', allowedAgents: ['codex'] }),
      }),
    );
    await render(<ProjectSettingsIndexScreen />);

    expect(await screen.findByLabelText(/^Sandbox(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^GitHub(,|$)/)).toBeNull();
    expect(screen.queryByLabelText(/^Dev Server(,|$)/)).toBeNull();
    // The same badge label the overview dot uses for an `absent` project.
    expect(screen.getByLabelText(/^Paused(,|$)/)).toBeOnTheScreen();
    expect(screen.getByText('Codex')).toBeOnTheScreen();
    expect(screen.getByText('Codex only')).toBeOnTheScreen();
  });

  // What an invited member sees (ADR 0023 §1). Each row left out leads to a
  // route the server refuses them, or to a connection set up on the
  // administrator's own accounts that never runs for the member; showing it
  // only ends in "forbidden". The harness reports Google Drive connected, so
  // the Drive row is what an administrator would see here.
  it.each([
    [
      'without Code',
      { canExecute: true, canCode: false, canManage: false },
      {
        shown: ['Instructions', 'Agents'],
        hidden: ['Doppler', 'GitHub account', 'Vulnerability scan', 'MCP'],
      },
    ],
    [
      'with Code',
      { canExecute: true, canCode: true, canManage: false },
      { shown: ['Doppler', 'GitHub account', 'Vulnerability scan'], hidden: ['MCP'] },
    ],
    [
      // The model list answers 403 to someone who may not start sessions.
      'who only reads',
      { canExecute: false, canCode: false, canManage: false },
      { shown: ['Instructions'], hidden: ['Agents', 'Doppler', 'Vulnerability scan'] },
    ],
  ])('shows a member %s only what they may use', async (_case, rights, rows) => {
    const detail = makeDetail();
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: { ...detail, viewer: { ...rights, isAdministrator: false, canDelete: false } },
      }),
    );
    await render(<ProjectSettingsIndexScreen />);
    for (const title of rows.shown)
      expect(await screen.findByLabelText(rowLabel(title))).toBeOnTheScreen();
    const administrators = ['Sandbox', 'GitHub repository', 'Design', 'Add connection'];
    const theirConnections = ['Google Drive', 'Network shares', 'Google services', 'Matrix rooms'];
    for (const title of [...rows.hidden, ...administrators, ...theirConnections])
      expect(screen.queryByLabelText(rowLabel(title))).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete project' })).toBeNull();
    if (rows.shown.includes('Agents'))
      expect(screen.getByText('Your default model')).toBeOnTheScreen();
  });

  const memberDetail = (canCode: boolean) => ({
    ...makeDetail(),
    viewer: {
      canExecute: true,
      canCode,
      canManage: false,
      isAdministrator: false,
      canDelete: false,
    },
  });

  it('drops the Connectors group for a member without Code', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient({ detail: memberDetail(false) }));
    await render(<ProjectSettingsIndexScreen />);
    expect(await screen.findByLabelText(rowLabel('Agents'))).toBeOnTheScreen();
    expect(screen.queryByText('Connectors')).toBeNull();
  });

  // A member reads the MCP servers their own turns may call; the switches stay
  // with the administrator whose connections they are. Loading the switches
  // would list the administrator's connections and answer "forbidden".
  it('lists a member’s own MCP servers read-only', async () => {
    const listHttpMcpConnections = jest.fn().mockRejectedValue(new Error('forbidden'));
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: memberDetail(false),
        listProjectMcpServers: jest.fn().mockResolvedValue([{ id: 'docs', name: 'Docs' }]),
        listHttpMcpConnections,
      }),
    );
    await render(<ProjectSettingsIndexScreen />);
    await fireEvent.press(await screen.findByLabelText(rowLabel('MCP')));
    expect(mockPush).toHaveBeenLastCalledWith({
      pathname: '/project/[id]/settings/services',
      params: { id: 'p/1', section: 'mcp' },
    });

    setSearchParams({ id: 'p/1', section: 'mcp' });
    await render(<ProjectServicesScreen />);
    expect(await screen.findByText('Docs')).toBeOnTheScreen();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText('Connections unavailable')).toBeNull();
  });

  it('explains an administrator’s connector to a member instead of loading it', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient({ detail: memberDetail(true) }));
    setSearchParams({ id: 'p/1', section: 'matrix' });
    await render(<ProjectServicesScreen />);
    expect(await screen.findByText('Set up by an administrator')).toBeOnTheScreen();
  });

  it('keeps Delete for the member who created the project', async () => {
    const detail = makeDetail();
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: {
          ...detail,
          viewer: {
            canExecute: true,
            canCode: true,
            canManage: true,
            isAdministrator: false,
            canDelete: true,
          },
        },
      }),
    );
    await render(<ProjectSettingsIndexScreen />);
    expect(await screen.findByRole('button', { name: 'Delete project' })).toBeOnTheScreen();
    // Starting and repairing the sandbox are a manager's (POST /projects/:id/repair).
    expect(screen.getByLabelText(rowLabel('Sandbox'))).toBeOnTheScreen();
  });

  it('keeps the repository connection action for local projects', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient({ detail: makeDetail({ kind: 'local' }) }));
    await render(<ProjectSettingsIndexScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Connect repository, GitHub(,|$)/));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/project/[id]/settings/repository',
      params: { id: 'p/1' },
    });
    expect(screen.getByText('Automatic')).toBeOnTheScreen();
    expect(screen.getByText('All agents')).toBeOnTheScreen();
  });

  it('keeps every editable field off the index', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient());
    await render(<ProjectSettingsIndexScreen />);

    await screen.findByLabelText(/^Doppler(,|$)/);
    expect(screen.queryByLabelText(/^Choose Doppler binding(,|$)/)).toBeNull();
    expect(screen.queryByLabelText(/^Start project(,|$)/)).toBeNull();
    expect(screen.queryByLabelText(/^Use the first allowed model(,|$)/)).toBeNull();
  });

  // `replace` here swapped this screen for `/` while the home it was opened from
  // stayed below it, so the overview came back carrying a back button to itself —
  // the "‹ Verity" on the top left of the project list. Popping to the existing
  // home is the whole fix, so the assertion is on which router verb runs.
  it('pops back to the existing overview after deleting a project', async () => {
    const deleteProject = jest.fn().mockResolvedValue({ projectId: 'p/1' });
    mockCreateVerityClient.mockReturnValue(makeClient({ deleteProject }));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
      buttons?.find((button) => button.text === 'Delete')?.onPress?.();
    });
    await render(<ProjectSettingsIndexScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Delete project(,|$)/));

    await waitFor(() => expect(deleteProject).toHaveBeenCalledWith('p/1'));
    await waitFor(() => expect(mockDismissTo).toHaveBeenCalledWith('/'));
    expect(mockReplace).not.toHaveBeenCalledWith('/');
    alert.mockRestore();
  });

  // The server deletes a project's sessions along with it, so the confirmation
  // must not promise the operator that they survive somewhere in the list.
  it('warns that the project sessions go with the project', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient({}));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await render(<ProjectSettingsIndexScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Delete project(,|$)/));

    const [title, message] = alert.mock.calls[0];
    expect(title).toBe('Delete project?');
    expect(message).toContain('sessions and their history');
    expect(message).not.toContain('stay in the list');
    alert.mockRestore();
  });
});

describe('project settings — sandbox', () => {
  it('shows a running sandbox with a Pause action and an update affordance', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: {
        ...base.project,
        state: 'active',
        sandboxUpdate: {
          state: 'available',
          kind: 'normal',
          category: 'software',
          reason: null,
          current: null,
          target: null,
          currentVersion: '1.22.1',
          currentRevision: null,
          targetVersion: '2.9.2',
          targetRevision: null,
          selfRepair: 'converging',
          turnBlocked: false,
          blockedBy: [],
          lastRepairFailure: null,
        },
      },
    };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail }));
    await render(<ProjectSandboxScreen />);

    // Not "Running": Verity is recreating this container onto the new image, and
    // the pill reads the same badge the overview dot pulses on. A green settled
    // "Running" beside a row saying a rebuild is in flight is the screen
    // reporting two states of one container.
    expect(await screen.findByLabelText(/^Updating secure workspace…(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Running(,|$)/)).toBeNull();
    // Still pausable — an update in flight is not a lifecycle transition.
    expect(screen.getByLabelText(/^Pause project(,|$)/)).toBeOnTheScreen();
    // The slim update row appears only because an update is available.
    expect(screen.getByLabelText(/^Update project sandbox(,|$)/)).toBeOnTheScreen();
    // Reads as reassurance, not as a fault: while Verity is still rebuilding the
    // sandbox the row says so, and the manual Update stays available anyway.
    expect(
      screen.getByText('Update pending — Verity is rebuilding this sandbox'),
    ).toBeOnTheScreen();
  });

  it('keeps manual retry available when image discovery is unknown and repair stalled', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: {
        ...base.project,
        state: 'active',
        sandboxUpdate: {
          state: 'unknown',
          kind: 'normal',
          category: 'software',
          reason: null,
          current: null,
          target: null,
          currentVersion: null,
          currentRevision: null,
          targetVersion: null,
          targetRevision: null,
          selfRepair: 'stalled',
          turnBlocked: false,
          blockedBy: [],
          lastRepairFailure: null,
        },
      },
    };
    const recreateProjectContainer = jest.fn().mockResolvedValue(detail.project);
    mockCreateVerityClient.mockReturnValue(makeClient({ detail, recreateProjectContainer }));
    await render(<ProjectSandboxScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Update project sandbox(,|$)/));
    expect(recreateProjectContainer).not.toHaveBeenCalled();
    expect(screen.getByText('Update sandbox now?')).toBeOnTheScreen();
    await fireEvent.press(screen.getAllByRole('button', { name: 'Update now' }).at(-1)!);
    await waitFor(() =>
      expect(recreateProjectContainer).toHaveBeenCalledWith('p/1', {
        confirmWarnings: true,
        forceRebuild: false,
        interruptServices: false,
        cancelTurns: false,
      }),
    );
  });

  it('dates an earlier failed update while a retry is running instead of reporting it stuck', async () => {
    // An earlier refusal shown without a time reads as the outcome of the retry
    // that is waiting for the build slot now.
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: {
        ...base.project,
        state: 'active',
        sandboxUpdate: {
          state: 'available',
          kind: 'normal',
          category: 'software',
          reason: null,
          current: null,
          target: null,
          currentVersion: '1.22.1',
          currentRevision: null,
          targetVersion: '2.9.2',
          targetRevision: null,
          selfRepair: 'converging',
          turnBlocked: false,
          blockedBy: [],
          lastRepairFailure: {
            at: '2026-11-10T14:41:24.000Z',
            message: 'Build storage admission rejected',
          },
        },
      },
    };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail }));
    await render(<ProjectSandboxScreen />);

    expect(
      await screen.findByText('Update pending — Verity is rebuilding this sandbox'),
    ).toBeOnTheScreen();
    // One dated line, with the server's message behind it rather than in place.
    expect(screen.getByText('Retrying after a failed update')).toBeOnTheScreen();
    // The year appears once the failure is from an earlier one than today.
    expect(
      screen.getByText(/^10 Nov(?: 2026)?, \d{2}:\d{2} · not enough storage$/),
    ).toBeOnTheScreen();
    expect(screen.queryByText('Update failed')).toBeNull();
    expect(screen.queryByText(/stuck/)).toBeNull();
  });

  it.each([false, true])(
    'gates turn cancellation on server support (%s) and confirmation',
    async (supported) => {
      const base = makeDetail();
      const detail: ProjectDetail = {
        ...base,
        project: {
          ...base.project,
          state: 'active',
          sandboxUpdate: {
            state: 'available',
            kind: 'normal',
            category: 'software',
            reason: null,
            current: null,
            target: null,
            currentVersion: '1.22.1',
            currentRevision: null,
            targetVersion: '2.9.2',
            targetRevision: null,
            selfRepair: 'stalled',
            turnBlocked: true,
            blockedBy: ['turn'],
            lastRepairFailure: null,
          },
        },
      };
      const recreateProjectContainer = jest.fn();
      mockCreateVerityClient.mockReturnValue(
        makeClient({
          detail,
          recreateProjectContainer,
          getHealth: jest
            .fn()
            .mockResolvedValue({ status: 'ok', sandboxServiceInterruptionSupported: supported }),
        }),
      );
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      await render(<ProjectSandboxScreen />);

      expect(
        await screen.findByText('Update waiting for a turn to finish — cancel it to update now'),
      ).toBeOnTheScreen();
      await fireEvent.press(screen.getByLabelText(/^Update project sandbox(,|$)/));
      expect(recreateProjectContainer).not.toHaveBeenCalled();
      if (supported) {
        expect(screen.getByText('Cancel turn and update?')).toBeOnTheScreen();
        await fireEvent.press(
          screen.getAllByRole('button', { name: 'Cancel turn and update' }).at(-1)!,
        );
        await waitFor(() =>
          expect(recreateProjectContainer).toHaveBeenCalledWith('p/1', {
            confirmWarnings: true,
            forceRebuild: false,
            interruptServices: true,
            cancelTurns: true,
          }),
        );
        expect(alert).not.toHaveBeenCalled();
      } else {
        const [title, message, buttons] = alert.mock.calls[0];
        expect(title).toBe('Update waiting');
        expect(message).toContain('does not support updating during activity');
        expect(buttons).toBeUndefined();
        expect(recreateProjectContainer).not.toHaveBeenCalled();
      }
      alert.mockRestore();
    },
  );

  // The Sandbox screen is where Start/Repair/Update live, so the finding and
  // the action that answers it are on the same surface.
  it('explains toolkit drift next to the sandbox actions', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: {
        ...base.project,
        toolkitDrift: { verdict: 'drifted', carrier: 'devcontainer' },
      },
    };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail }));
    await render(<ProjectSandboxScreen />);

    await fireEvent.press(await screen.findByText('Verification outdated'));
    expect(
      await screen.findByText(/attestation verdict no longer holds and needs re-checking/),
    ).toBeOnTheScreen();
    expect(screen.getByText(/rebuilds and re-attests it/)).toBeOnTheScreen();
  });

  // A base-image project must not be told to repair its way out of this: only a
  // rebuilt base image changes what that image contains.
  it('does not promise a rebuild for a base-image project', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: {
        ...base.project,
        toolkitDrift: { verdict: 'drifted', carrier: 'base-image' },
      },
    };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail }));
    await render(<ProjectSandboxScreen />);

    await fireEvent.press(await screen.findByText('Verification outdated'));
    expect(await screen.findByText(/only a rebuilt base image fixes it/)).toBeOnTheScreen();
  });

  it('stays silent when the recorded toolkit matches', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: {
        ...base.project,
        toolkitDrift: { verdict: 'matches', carrier: 'devcontainer' },
      },
    };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail }));
    await render(<ProjectSandboxScreen />);

    expect(await screen.findByLabelText(/^Paused(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByText(/needs re-checking/)).toBeNull();
  });

  // The warning sits in the sandbox card rather than on a facts list somewhere
  // else, appears exactly once, and is not mistaken for a failed rebuild.
  it('surfaces a project provision warning beside the sandbox actions', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: {
        ...base.project,
        provisionWarning: 'Runner supervisor is disabled after boundary attestation failed.',
      },
    };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail }));
    await render(<ProjectSandboxScreen />);

    expect(
      await screen.findByText('Runner supervisor is disabled after boundary attestation failed.'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Sandbox warning')).toBeOnTheScreen();
    expect(screen.queryByText('Rebuild failed')).toBeNull();
    expect(screen.queryByText('Provision warning')).toBeNull();
  });

  it('shows a rebuilding status instead of Running during an image rebuild', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: {
        ...base.project,
        state: 'active',
        provisionWarning: 'Project image rebuild is in progress.',
      },
    };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail }));
    await render(<ProjectSandboxScreen />);

    expect(await screen.findByLabelText(/^Rebuilding secure workspace…(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Running(,|$)/)).toBeNull();
  });

  // The pill reads from the shared `projectBadge`, so it names the container state
  // the same way the overview dot does — and never falls back to the raw state id
  // (it used to render a literal "container_starting" at the operator).
  // The project screen and its settings routes stack on top of each other, and
  // Home lists the same project. An action's answer goes into the store they
  // share, so every one of them shows it without a read of its own.
  it('puts an action result into the store every view of the project shows', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = { ...base, project: { ...base.project, state: 'active' } };
    const deprovisionProject = jest.fn().mockResolvedValue({ ...detail.project, state: 'absent' });
    mockCreateVerityClient.mockReturnValue(makeClient({ detail, deprovisionProject }));
    const shared = await renderHook(() => useOverviewStore(getVerityBaseUrl()));
    await render(<ProjectSandboxScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Pause project(,|$)/));
    await fireEvent.press(screen.getByRole('button', { name: 'Pause sandbox' }));
    await waitFor(() => expect(deprovisionProject).toHaveBeenCalledWith('p/1', { purge: false }));
    await waitFor(() => expect(shared.result.current.project('p/1')?.state).toBe('absent'));
    expect(await screen.findByLabelText(/^Start project(,|$)/)).toBeOnTheScreen();
    await shared.unmount();
  });

  // Every stacked screen sees the same `pending` status on load; without a
  // shared guard each would PATCH it, and the server would take three writes
  // for one migration.
  it('migrates a pending setup status once for the whole project stack', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: { ...base.project, setupStatus: 'pending' },
    };
    let finishPatch: (() => void) | undefined;
    const setProjectSetupStatus = jest.fn(
      () =>
        new Promise((resolve) => {
          finishPatch = () => resolve({ ...detail.project, setupStatus: 'complete' });
        }),
    );
    mockCreateVerityClient.mockReturnValue(makeClient({ detail, setProjectSetupStatus }));
    await render(
      <>
        <ProjectSettingsIndexScreen />
        <ProjectSandboxScreen />
      </>,
    );

    expect(await screen.findByLabelText(/^Delete project(,|$)/)).toBeOnTheScreen();
    expect(await screen.findByLabelText(/^Start project(,|$)/)).toBeOnTheScreen();
    await waitFor(() => expect(setProjectSetupStatus).toHaveBeenCalledWith('p/1', 'complete'));
    expect(setProjectSetupStatus).toHaveBeenCalledTimes(1);
    // Settling the PATCH must not let the second instance, whose own fetch
    // still says `pending`, take its turn at the same migration.
    await act(async () => {
      finishPatch?.();
    });
    expect(setProjectSetupStatus).toHaveBeenCalledTimes(1);
  });

  it('offers Start for a paused sandbox and hides the update row', async () => {
    // The default fixture is `absent` (paused) with no sandbox update.
    mockCreateVerityClient.mockReturnValue(makeClient({ detail: makeDetail() }));
    await render(<ProjectSandboxScreen />);

    expect(await screen.findByLabelText(/^Paused(,|$)/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Start project(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Update project sandbox(,|$)/)).toBeNull();
  });

  it('offers Repair for a failed sandbox', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = { ...base, project: { ...base.project, state: 'failed' } };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail }));
    await render(<ProjectSandboxScreen />);

    expect(await screen.findByLabelText(/^Needs repair(,|$)/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Repair project(,|$)/)).toBeOnTheScreen();
  });

  it('offers Repair while a sandbox is starting', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: { ...base.project, state: 'container_starting', setupStatus: 'complete' },
    };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail }));
    await render(<ProjectSandboxScreen />);

    expect(await screen.findByLabelText(/^Starting secure workspace…(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^container_starting(,|$)/)).toBeNull();
    expect(screen.getByLabelText(/^Repair project(,|$)/)).toBeOnTheScreen();
  });

  // The escape hatch for a devcontainer change the image cache cannot see:
  // Update and Repair both reuse the content-hash-cached tag, so only this
  // action rebuilds. It has to reach the server as an explicit `forceRebuild`,
  // otherwise it is just another Repair.
  it('rebuilds the image without the build cache when asked to', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: {
        ...base.project,
        state: 'active',
        imageRef: 'verity-devc-heey-global-verity:0123456789ab',
      },
    };
    const recreateProjectContainer = jest.fn().mockResolvedValue(detail.project);
    mockCreateVerityClient.mockReturnValue(
      makeClient({ detail, recreateProjectContainer, getHealth: healthWithRebuild() }),
    );
    await render(<ProjectSandboxScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Rebuild project image(,|$)/));
    expect(screen.getByText('Rebuild image?')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Rebuild' }));

    await waitFor(() =>
      expect(recreateProjectContainer).toHaveBeenCalledWith('p/1', {
        confirmWarnings: true,
        forceRebuild: true,
        interruptServices: false,
        cancelTurns: false,
      }),
    );
  });

  // The canonical reason to want a cacheless rebuild: the project built once and
  // now fails. `imageRef` names the last SUCCESSFUL provision and survives a
  // failed one, so the action has to still be there in that state.
  it('offers the rebuild action for a failed project that built once', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: {
        ...base.project,
        state: 'failed',
        imageRef: 'verity-devc-heey-global-verity:0123456789ab',
      },
    };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail, getHealth: healthWithRebuild() }));
    await render(<ProjectSandboxScreen />);

    expect(await screen.findByLabelText(/^Repair project(,|$)/)).toBeOnTheScreen();
    expect(await screen.findByLabelText(/^Rebuild project image(,|$)/)).toBeOnTheScreen();
  });

  // A project running the pulled sandbox image has no build of its own to redo,
  // and a paused one has no container the server would accept a recreate for.
  it('hides the rebuild action for a base-image project and while paused', async () => {
    const base = makeDetail();
    const pulled: ProjectDetail = {
      ...base,
      project: {
        ...base.project,
        state: 'active',
        imageRef: 'ghcr.io/heey-global/verity-sandbox@sha256:abc',
      },
    };
    mockCreateVerityClient.mockReturnValue(
      makeClient({ detail: pulled, getHealth: healthWithRebuild() }),
    );
    const view = await render(<ProjectSandboxScreen />);

    expect(await screen.findByLabelText(/^Pause project(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Rebuild project image(,|$)/)).toBeNull();
    await view.unmount();

    const paused: ProjectDetail = {
      ...base,
      project: { ...base.project, imageRef: 'verity-devc-heey-global-verity:0123456789ab' },
    };
    mockCreateVerityClient.mockReturnValue(
      makeClient({ detail: paused, getHealth: healthWithRebuild() }),
    );
    await render(<ProjectSandboxScreen />);

    expect(await screen.findByLabelText(/^Start project(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Rebuild project image(,|$)/)).toBeNull();
  });

  // The app ships on its own release train, and the server's recreate body schema
  // is non-strict: an older server would STRIP `forceRebuild` and recreate from
  // the cached image, so the operator would wait out a rebuild that rebuilt
  // nothing. Hide the action until the server says it honours the flag.
  it('hides the rebuild action from a server that does not report the capability', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: {
        ...base.project,
        state: 'active',
        imageRef: 'verity-devc-heey-global-verity:0123456789ab',
      },
    };
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail,
        // An older server: liveness only, no capability keys at all.
        getHealth: jest.fn().mockResolvedValue({ status: 'ok' }),
      }),
    );
    await render(<ProjectSandboxScreen />);

    expect(await screen.findByLabelText(/^Pause project(,|$)/)).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Rebuild project image(,|$)/)).toBeNull();
  });
});

describe('project settings — connected services', () => {
  it.each([
    ['doppler', 'Secrets', 'Files', 'Tools'],
    ['drive', 'Files', 'Secrets', 'Tools'],
    ['mcp', 'Tools', 'Secrets', 'Files'],
  ])('shows only the %s project binding', async (section, visible, hiddenA, hiddenB) => {
    setSearchParams({ id: 'p/1', section });
    mockCreateVerityClient.mockReturnValue(makeClient());
    await render(<ProjectServicesScreen />);

    expect(await screen.findByText(visible)).toBeOnTheScreen();
    expect(screen.queryByText(hiddenA)).toBeNull();
    expect(screen.queryByText(hiddenB)).toBeNull();
  });

  it('enables an MCP connection for the project with a switch', async () => {
    const setProjectMcpBinding = jest.fn().mockResolvedValue(undefined);
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        listHttpMcpConnections: jest
          .fn()
          .mockResolvedValue([{ id: 'c1', name: 'Linear', enabled: true }]),
        setProjectMcpBinding,
      }),
    );
    await render(<ProjectServicesScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Linear(,|$)/));
    await waitFor(() => expect(setProjectMcpBinding).toHaveBeenCalledWith('p/1', 'c1', true));
  });

  it('keeps MCP creation out of project settings when no connections exist', async () => {
    setSearchParams({ id: 'p/1', section: 'mcp' });
    mockCreateVerityClient.mockReturnValue(makeClient());
    await render(<ProjectServicesScreen />);

    expect(
      await screen.findByText(/Add and authorize MCP servers in Verity settings/),
    ).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Add connection(,|$)/)).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('offers Matrix account setup from project room settings', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient());
    await render(<ProjectServicesScreen />);

    expect(await screen.findByText('Secrets')).toBeOnTheScreen();
    expect(await screen.findByText('Matrix rooms')).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Connect Matrix(,|$)/)).toBeOnTheScreen();
  });
});

describe('project settings — agents', () => {
  it('keeps a saved model when an older project refresh finishes afterward', async () => {
    const before = makeDetail();
    const client = makeClient({ detail: before });
    const getProject = client.getProject as jest.Mock;
    let finishRefresh: (() => void) | undefined;
    mockCreateVerityClient.mockReturnValue(client);
    await render(<ProjectModelScreen />);

    expect(await screen.findByLabelText(/^Use model Codex, codex\/default(,|$)/)).toBeOnTheScreen();
    const initialLoads = getProject.mock.calls.length;
    getProject.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRefresh = () => resolve(before);
        }),
    );
    await act(() => refocus());
    await waitFor(() => expect(getProject).toHaveBeenCalledTimes(initialLoads + 1));

    await fireEvent.press(screen.getByLabelText(/^Use model Codex, codex\/default(,|$)/));
    await waitFor(() =>
      expect(
        screen.getByLabelText(/^Use model Codex, codex\/default(,|$)/).props.accessibilityState
          .checked,
      ).toBe(true),
    );
    await act(async () => finishRefresh?.());
    expect(
      screen.getByLabelText(/^Use model Codex, codex\/default(,|$)/).props.accessibilityState
        .checked,
    ).toBe(true);
  });

  it('offers Automatic plus the models the project can spawn', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient());
    await render(<ProjectModelScreen />);

    const serverDefault = await screen.findByLabelText(/^Use the first allowed model(,|$)/);
    expect(serverDefault.props.accessibilityState.checked).toBe(true);
    expect(
      screen.getByLabelText(/^Use model Claude Sonnet 4\.6, claude-sonnet-4-6(,|$)/),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Use model Codex, codex\/default(,|$)/)).toBeOnTheScreen();
  });

  it('distinguishes overlapping models by OpenCode account when saving the project default', async () => {
    const first = 'verity-first/common';
    const second = 'verity-second/common';
    const setOwnProjectDefaultModel = jest.fn().mockResolvedValue({ defaultModel: second });
    mockCreateVerityClient.mockReturnValue(
      Object.assign(
        makeClient({
          listModels: jest.fn().mockResolvedValue({ models: ['verity/common', first, second] }),
          setOwnProjectDefaultModel,
        }),
        {
          listProviderConnections: jest.fn().mockResolvedValue({
            connections: ['first', 'second'].map((id) => ({
              id,
              provider: 'opencode',
              baseUrl: 'https://gateway.test/v1',
              models: ['common'],
              isDefault: id === 'first',
            })),
          }),
        },
      ),
    );
    await render(<ProjectModelScreen />);
    expect(await screen.findByText('gateway.test (1) · Personal')).toBeOnTheScreen();
    expect(screen.getAllByText('common')).toHaveLength(2);
    await fireEvent.press(
      screen.getByLabelText(/^Use model common, gateway\.test \(2\) · Personal/),
    );
    await waitFor(() => expect(setOwnProjectDefaultModel).toHaveBeenCalledWith('p/1', second));
  });

  // The default model is the signed-in person's own (ADR 0023 §3): it is saved
  // through their own route, never as a project setting everyone shares.
  it('saves the person’s own default model when picked and null for Automatic', async () => {
    const updateProjectSettings = jest.fn();
    const setOwnProjectDefaultModel = jest
      .fn()
      .mockImplementation((_id: string, model: string | null) =>
        Promise.resolve({ defaultModel: model }),
      );
    mockCreateVerityClient.mockReturnValue(
      makeClient({ updateProjectSettings, setOwnProjectDefaultModel }),
    );
    await render(<ProjectModelScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Use model Codex, codex\/default(,|$)/));
    await waitFor(() =>
      expect(setOwnProjectDefaultModel).toHaveBeenCalledWith('p/1', 'codex/default'),
    );
    expect(updateProjectSettings).not.toHaveBeenCalled();
    expect(
      (await screen.findByLabelText(/^Use model Codex, codex\/default(,|$)/)).props
        .accessibilityState.checked,
    ).toBe(true);

    await fireEvent.press(screen.getByLabelText(/^Use the first allowed model(,|$)/));
    await waitFor(() => expect(setOwnProjectDefaultModel).toHaveBeenLastCalledWith('p/1', null));
  });

  // The toggles PATCH the agent list alone; a list naming every agent is stored
  // as null so agents connected later are allowed too.
  it('turns an agent off and back on through allowedAgents', async () => {
    const updateProjectSettings = jest
      .fn()
      .mockImplementation((_id: string, patch: object) =>
        Promise.resolve({ ...makeDetail().settings, ...patch }),
      );
    mockCreateVerityClient.mockReturnValue(makeClient({ updateProjectSettings }));
    await render(<ProjectModelScreen />);

    for (const agent of ['Claude', 'Codex', 'OpenCode']) {
      expect((await screen.findByLabelText(agent)).props.accessibilityState.checked).toBe(true);
    }
    await fireEvent.press(screen.getByLabelText(/^Codex(,|$)/));
    await waitFor(() =>
      expect(updateProjectSettings).toHaveBeenCalledWith('p/1', {
        allowedAgents: ['claude', 'opencode'],
      }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText(/^Codex(,|$)/).props.accessibilityState.checked).toBe(false),
    );
    await fireEvent.press(screen.getByLabelText(/^Codex(,|$)/));
    await waitFor(() =>
      expect(updateProjectSettings).toHaveBeenLastCalledWith('p/1', { allowedAgents: null }),
    );
  });

  it('keeps the latest project models when post-save refreshes finish out of order', async () => {
    const all = { models: ['claude-sonnet-4-6', 'codex/default', 'verity/kimi-k2'] };
    const pending: Array<(value: typeof all) => void> = [];
    let projectReads = 0;
    const listModels = jest.fn().mockImplementation((projectId?: string) => {
      if (projectId === undefined || projectReads++ === 0) return Promise.resolve(all);
      return new Promise<typeof all>((resolve) => pending.push(resolve));
    });
    const updateProjectSettings = jest
      .fn()
      .mockImplementation((_id: string, patch: object) =>
        Promise.resolve({ ...makeDetail().settings, ...patch }),
      );
    mockCreateVerityClient.mockReturnValue(makeClient({ listModels, updateProjectSettings }));
    await render(<ProjectModelScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Codex(,|$)/));
    await waitFor(() => expect(pending).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByLabelText(/^Claude(,|$)/).props.accessibilityState.disabled).toBe(false),
    );
    await fireEvent.press(screen.getByLabelText(/^Claude(,|$)/));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1]?.({ models: ['verity/kimi-k2'] }));
    expect(
      screen.queryByLabelText(/^Use model Claude Sonnet 4\.6, claude-sonnet-4-6(,|$)/),
    ).toBeNull();
    // A late refresh must not reintroduce models excluded by the newer saved rule.
    await act(async () => pending[0]?.({ models: ['claude-sonnet-4-6', 'verity/kimi-k2'] }));
    expect(
      screen.queryByLabelText(/^Use model Claude Sonnet 4\.6, claude-sonnet-4-6(,|$)/),
    ).toBeNull();
  });

  it('locks the final allowed agent even when disconnected', async () => {
    const client = makeClient({
      detail: makeDetail({ allowedAgents: ['codex'] }),
      listModels: jest.fn().mockResolvedValue({ models: ['claude-sonnet-4-6'] }),
    });
    mockCreateVerityClient.mockReturnValue(client);
    await render(<ProjectModelScreen />);

    const codex = await screen.findByLabelText(/^Codex(,|$)/);
    expect(codex.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(codex);
    expect(client.updateProjectSettings).not.toHaveBeenCalled();
  });

  // A banner sliding in above the list while a toggle saves shifts the whole
  // screen; the flipped toggle is the feedback.
  it('flips a toggle at once without a saving banner or dimmed rows', async () => {
    let finish: (() => void) | undefined;
    const updateProjectSettings = jest.fn().mockImplementation(
      (_id: string, patch: object) =>
        new Promise((resolve) => {
          finish = () => resolve({ ...makeDetail().settings, ...patch });
        }),
    );
    mockCreateVerityClient.mockReturnValue(makeClient({ updateProjectSettings }));
    await render(<ProjectModelScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Codex(,|$)/));
    expect(screen.getByLabelText(/^Codex(,|$)/).props.accessibilityState).toMatchObject({
      checked: false,
      disabled: false,
    });
    expect(screen.queryByText('Saving changes…')).toBeNull();
    await act(async () => finish?.());
    expect(screen.getByLabelText(/^Codex(,|$)/).props.accessibilityState.checked).toBe(false);
  });

  // Dropping a tap that lands mid-save leaves the screen showing one state while
  // the project keeps another.
  it('sends a toggle tapped during a save once that save lands', async () => {
    const finishers: (() => void)[] = [];
    const updateProjectSettings = jest.fn().mockImplementation(
      (_id: string, patch: object) =>
        new Promise((resolve) => {
          finishers.push(() => resolve({ ...makeDetail().settings, ...patch }));
        }),
    );
    mockCreateVerityClient.mockReturnValue(makeClient({ updateProjectSettings }));
    await render(<ProjectModelScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Codex(,|$)/));
    await fireEvent.press(screen.getByLabelText(/^OpenCode(,|$)/));
    expect(screen.getByLabelText(/^OpenCode(,|$)/).props.accessibilityState.checked).toBe(false);
    expect(updateProjectSettings).toHaveBeenCalledTimes(1);

    await act(async () => finishers[0]?.());
    await waitFor(() =>
      expect(updateProjectSettings).toHaveBeenLastCalledWith('p/1', { allowedAgents: ['claude'] }),
    );
    await act(async () => finishers[1]?.());
    expect(screen.getByLabelText(/^Claude(,|$)/).props.accessibilityState.checked).toBe(true);
    expect(screen.getByLabelText(/^OpenCode(,|$)/).props.accessibilityState.checked).toBe(false);
  });

  it('disables an excluded model while its agent restriction is saving', async () => {
    let finish: (() => void) | undefined;
    const updateProjectSettings = jest.fn().mockImplementation(
      (_id: string, patch: object) =>
        new Promise((resolve) => {
          finish = () => resolve({ ...makeDetail().settings, ...patch });
        }),
    );
    mockCreateVerityClient.mockReturnValue(makeClient({ updateProjectSettings }));
    await render(<ProjectModelScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Codex(,|$)/));
    const model = screen.getByLabelText(/^Use model Codex, codex\/default(,|$)/);
    expect(model.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(model);
    expect(updateProjectSettings).toHaveBeenCalledTimes(1);
    await act(async () => finish?.());
    expect(updateProjectSettings).toHaveBeenCalledTimes(1);
  });

  it('clears a queued default when its agent is subsequently excluded', async () => {
    const finishers: (() => void)[] = [];
    const updateProjectSettings = jest.fn().mockImplementation(
      (_id: string, patch: object) =>
        new Promise((resolve) => {
          finishers.push(() => resolve({ ...makeDetail().settings, ...patch }));
        }),
    );
    mockCreateVerityClient.mockReturnValue(makeClient({ updateProjectSettings }));
    await render(<ProjectModelScreen />);

    await fireEvent.press(await screen.findByLabelText(/^OpenCode(,|$)/));
    await fireEvent.press(screen.getByLabelText(/^Use model Codex, codex\/default(,|$)/));
    await fireEvent.press(screen.getByLabelText(/^Codex(,|$)/));
    await act(async () => finishers[0]?.());
    await waitFor(() =>
      expect(updateProjectSettings).toHaveBeenLastCalledWith('p/1', {
        allowedAgents: ['claude'],
      }),
    );
    await act(async () => finishers[1]?.());
  });

  // Turning off the last connected agent would leave the project unable to start
  // any session, so its toggle cannot be switched off.
  it('locks the last connected allowed agent and lists the project models', async () => {
    const listModels = jest.fn().mockImplementation((projectId?: string) =>
      Promise.resolve(
        projectId === undefined
          ? { models: ['claude-sonnet-4-6', 'codex/default'], default: 'claude-sonnet-4-6' }
          : {
              models: ['claude-sonnet-4-6'],
              default: 'claude-sonnet-4-6',
              allowedAgents: ['claude'],
            },
      ),
    );
    mockCreateVerityClient.mockReturnValue(
      makeClient({ detail: makeDetail({ allowedAgents: ['claude'] }), listModels }),
    );
    await render(<ProjectModelScreen />);

    expect((await screen.findByLabelText(/^Claude(,|$)/)).props.accessibilityState.disabled).toBe(
      true,
    );
    expect(screen.getByLabelText(/^Codex(,|$)/).props.accessibilityState.checked).toBe(false);
    expect(screen.queryByLabelText(/^OpenCode(,|$)/)).toBeNull();
    expect(
      await screen.findByText('First allowed model · currently Claude Sonnet 4.6'),
    ).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Use model Codex, codex\/default(,|$)/)).toBeNull();
    expect(listModels).toHaveBeenCalledWith('p/1');
  });

  // A model the server no longer offers is still what this project starts
  // sessions with. Hiding it would show nothing selected while the setting
  // silently stays in force.
  it('keeps a stored model visible and selected when the server no longer lists it', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient({ detail: makeDetail({ defaultModel: 'claude-opus-4-8' }) }),
    );
    await render(<ProjectModelScreen />);

    expect(
      (await screen.findByLabelText(/^Use model Claude Opus 4\.8, claude-opus-4-8(,|$)/)).props
        .accessibilityState.checked,
    ).toBe(true);
    expect(
      screen.getByLabelText(/^Use the first allowed model(,|$)/).props.accessibilityState.checked,
    ).toBe(false);
  });
});

describe('project settings — repository', () => {
  it('shows the bound repository for a GitHub project', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient());
    await render(<ProjectRepositoryScreen />);

    expect(await screen.findByText('heey-global/verity')).toBeOnTheScreen();
    expect(screen.getByText('No published release')).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Connect project to GitHub(,|$)/)).toBeNull();
  });

  it('disconnects GitHub only after confirming that local data is retained', async () => {
    const disconnectProjectFromGitHub = jest
      .fn()
      .mockResolvedValue({ project: { ...makeDetail().project, kind: 'local' } });
    mockCreateVerityClient.mockReturnValue(makeClient({ disconnectProjectFromGitHub }));
    await render(<ProjectRepositoryScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Disconnect GitHub' }));
    expect(disconnectProjectFromGitHub).not.toHaveBeenCalled();
    expect(screen.getByText(/Documents, code, commits and session history stay/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() =>
      expect(disconnectProjectFromGitHub).toHaveBeenCalledWith(makeDetail().project.id),
    );
  });

  it('connects a local project to a repository the installation can see', async () => {
    const linkProjectToGitHub = jest
      .fn()
      .mockResolvedValue({ project: { ...makeDetail().project, kind: 'github' } });
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: makeDetail({ kind: 'local' }),
        listAvailableRepositories: jest
          .fn()
          .mockResolvedValue([{ ...makeDetail().project, id: 'r/1', owner: 'acme', repo: 'site' }]),
        linkProjectToGitHub,
      }),
    );
    await render(<ProjectRepositoryScreen />);

    // Linking pushes history, so nothing is preselected for a single tap.
    expect(await screen.findByLabelText(/^Connect project to GitHub(,|$)/)).toBeDisabled();
    await fireEvent.press(await screen.findByText('acme/site'));
    await fireEvent.press(screen.getByLabelText(/^Connect project to GitHub(,|$)/));
    expect(linkProjectToGitHub).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(linkProjectToGitHub).toHaveBeenCalledWith('p/1', 'acme/site'));
  });

  // Linking through the GitHub route would bind a Forgejo repository to the
  // wrong host; the Forgejo choice must carry its connection id.
  it('connects a local project to a Forgejo repository through its connection', async () => {
    const linkProject = jest
      .fn()
      .mockResolvedValue({ project: { ...makeDetail({ kind: 'forgejo' }).project } });
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: makeDetail({ kind: 'local' }),
        listAvailableRepositories: jest
          .fn()
          .mockResolvedValue([{ ...makeDetail().project, id: 'r/1', owner: 'acme', repo: 'site' }]),
        listConnections: jest.fn().mockResolvedValue(forgejoConnections()),
        listConnectionRepositories: jest
          .fn()
          .mockResolvedValue([{ owner: 'team', repo: 'website', archived: false }]),
        linkProject,
      }),
    );
    await render(<ProjectRepositoryScreen />);

    await fireEvent.press(await screen.findByText('acme/site'));
    await fireEvent.press(await screen.findByLabelText(/^Forgejo, git\.example\.org/));
    // The GitHub choice must not travel with the Forgejo connection.
    expect(screen.getByLabelText(/^Connect project to Forgejo(,|$)/)).toBeDisabled();
    await fireEvent.press(await screen.findByText('team/website'));
    await fireEvent.press(screen.getByLabelText(/^Connect project to Forgejo(,|$)/));
    await fireEvent.press(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(linkProject).toHaveBeenCalledWith('p/1', 'team/website', 'forgejo-1'),
    );
  });

  it('offers only the connected code host when GitHub is not connected', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: makeDetail({ kind: 'local' }),
        getVeritySettings: jest.fn().mockResolvedValue({}),
        listAvailableRepositories: jest.fn().mockResolvedValue([]),
        listConnections: jest.fn().mockResolvedValue(forgejoConnections()),
        listConnectionRepositories: jest.fn().mockResolvedValue([]),
      }),
    );
    await render(<ProjectRepositoryScreen />);

    expect(await screen.findByLabelText(/^Forgejo, git\.example\.org/)).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^GitHub, github\.com/)).toBeNull();
  });

  it('reloads repository hosts after returning from connection setup', async () => {
    const connections = jest
      .fn()
      .mockResolvedValue({ connections: [], forgejoProjectsAvailable: true });
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: makeDetail({ kind: 'local' }),
        getVeritySettings: jest.fn().mockResolvedValue({}),
        listAvailableRepositories: jest.fn().mockResolvedValue([]),
        listConnections: connections,
        listConnectionRepositories: jest.fn().mockResolvedValue([]),
      }),
    );
    await render(<ProjectRepositoryScreen />);
    await fireEvent.press(await screen.findByText('Open Connectors'));
    connections.mockResolvedValue(forgejoConnections());
    await act(() => refocus());
    expect(await screen.findByLabelText(/^Forgejo, git\.example\.org/)).toBeOnTheScreen();
  });

  it('sends a local project without any code host to Connectors', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: makeDetail({ kind: 'local' }),
        getVeritySettings: jest.fn().mockResolvedValue({}),
        listAvailableRepositories: jest.fn().mockResolvedValue([]),
      }),
    );
    await render(<ProjectRepositoryScreen />);

    await fireEvent.press(await screen.findByText('Open Connectors'));
    expect(mockPush).toHaveBeenCalledWith('/settings/services');
  });

  it('shows a Forgejo project with its instance and opens it there', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: makeDetail({ kind: 'forgejo' }),
        listConnections: jest.fn().mockResolvedValue(forgejoConnections()),
      }),
    );
    await render(<ProjectRepositoryScreen />);

    expect(await screen.findByText('Forgejo (git.example.org)')).toBeOnTheScreen();
    expect(screen.queryByText('Latest release')).toBeNull();
    await fireEvent.press(screen.getByText('Open in browser'));
    expect(openURL).toHaveBeenCalledWith('https://git.example.org/heey-global/verity');
  });
});

describe('project settings index — code hosts', () => {
  it('offers Forgejo for a local project when only Forgejo is connected', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: makeDetail({ kind: 'local' }),
        getVeritySettings: jest.fn().mockResolvedValue({}),
        listConnections: jest.fn().mockResolvedValue(forgejoConnections()),
      }),
    );
    await render(<ProjectSettingsIndexScreen />);
    expect(await screen.findByLabelText(/^Connect repository, Forgejo(,|$)/)).toBeOnTheScreen();
  });

  it('hides the action when Forgejo cannot run projects on this server', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: makeDetail({ kind: 'local' }),
        getVeritySettings: jest.fn().mockResolvedValue({}),
        listConnections: jest.fn().mockResolvedValue(forgejoConnections(false)),
      }),
    );
    await render(<ProjectSettingsIndexScreen />);
    expect(await screen.findByLabelText(/^Google Drive,/)).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Connect repository/)).toBeNull();
  });

  it('names a Forgejo project by its host', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        detail: makeDetail({ kind: 'forgejo' }),
        listConnections: jest.fn().mockResolvedValue(forgejoConnections()),
      }),
    );
    await render(<ProjectSettingsIndexScreen />);
    expect(
      await screen.findByLabelText(/^Forgejo repository, heey-global\/verity · git\.example\.org/),
    ).toBeOnTheScreen();
  });
});

it('changes only the selected account-bound project Drive folder mode', async () => {
  setSearchParams({ id: 'p/1', section: 'drive' });
  const connectProjectGoogleDriveFolder = jest.fn().mockResolvedValue({});
  const client = makeClient({ detail: makeDetail() });
  Object.assign(client, {
    listProjectDriveFolders: jest.fn().mockResolvedValue([
      {
        id: 'link',
        projectId: 'p/1',
        accountId: 'work',
        accountEmail: 'work@example.test',
        accountName: null,
        folderId: 'root',
        name: 'Documents',
        accessMode: 'read-only',
      },
    ]),
    connectProjectGoogleDriveFolder,
  });
  mockCreateVerityClient.mockReturnValue(client);
  await render(<ProjectServicesScreen />);
  await fireEvent.press(await screen.findByText('Google Drive folders'));
  await fireEvent.press(await screen.findByText('Documents'));
  await fireEvent.press(await screen.findByLabelText(/^Allow changes to Google Drive files(,|$)/));
  await waitFor(() =>
    expect(connectProjectGoogleDriveFolder).toHaveBeenCalledWith(
      'p/1',
      'root',
      'read-write',
      'work',
    ),
  );
});

// What the Sandbox offers by right (ADR 0023 §1): Start and Repair run
// `POST /projects/:id/repair` (manage), Pause `POST /projects/:id/deprovision`
// (the creator or an administrator), and Update and Rebuild run through Verity
// Control (administrators). A button for anything else ends in "forbidden".
import { PROJECT_IMAGE_REBUILDING_WARNING, type ProjectDetail } from '@verity/mobile';
import { fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
jest.mock('../lib/homePreferences', () => ({ useNewDesignChoice: () => false }));

import ProjectSettingsIndexScreen from '../app/project/[id]/settings/index';
import ProjectSandboxScreen from '../app/project/[id]/settings/sandbox';
import { healthWithRebuild, makeClient, makeDetail } from './support/projectHarness';
import {
  mockCreateVerityClient,
  mockPush,
  resetSettingsHarness,
  setSearchParams,
} from './support/settingsHarness';

beforeEach(() => setSearchParams({ id: 'p/1' }));
afterEach(() => {
  resetSettingsHarness();
  jest.restoreAllMocks();
});

const member = (rights: { manage?: boolean; creator?: boolean }) => ({
  canExecute: true,
  canCode: true,
  canManage: rights.manage === true,
  isAdministrator: false,
  canDelete: rights.creator === true,
});

/** A project on a built image, with an update waiting. */
function project(
  state: 'active' | 'absent' | 'failed',
  viewer: ProjectDetail['viewer'],
): ProjectDetail {
  const base = makeDetail();
  return {
    ...base,
    viewer,
    project: {
      ...base.project,
      state,
      imageRef: 'verity-devc-heey-global-verity:0123456789ab',
      sandboxUpdate: {
        state: 'available',
        kind: 'normal',
        category: 'software',
        reason: null,
        current: null,
        target: null,
        currentVersion: '1.0.0',
        currentRevision: null,
        targetVersion: '2.0.0',
        targetRevision: null,
        selfRepair: 'converging',
        turnBlocked: false,
        blockedBy: [],
        lastRepairFailure: null,
      },
    },
  };
}

async function renderSandbox(detail: ProjectDetail) {
  mockCreateVerityClient.mockReturnValue(
    Object.assign(makeClient({ detail, getHealth: healthWithRebuild() }), {
      getProjectEgress: jest.fn().mockResolvedValue({ revision: 1, requests: {}, grants: [] }),
    }),
  );
  await render(<ProjectSandboxScreen />);
}

const label = (text: string) => new RegExp(`^${text}(,|$)`);

it('lets a manager repair a failed sandbox, but not update or rebuild it', async () => {
  await renderSandbox(project('failed', member({ manage: true })));
  expect(await screen.findByLabelText(label('Repair project'))).toBeOnTheScreen();
  expect(await screen.findByText('2.0.0', { exact: false })).toBeOnTheScreen();
  expect(screen.queryByLabelText(label('Update project sandbox'))).toBeNull();
  expect(screen.queryByLabelText(label('Rebuild project image'))).toBeNull();
});

it('lets a manager who did not create the project start it, never pause it', async () => {
  await renderSandbox(project('absent', member({ manage: true })));
  expect(await screen.findByLabelText(label('Start project'))).toBeOnTheScreen();
  await screen.unmount();
  await renderSandbox(project('active', member({ manage: true })));
  expect(await screen.findByText(/Agents work in here/)).toBeOnTheScreen();
  expect(screen.queryByLabelText(label('Pause project'))).toBeNull();
});

it('lets the creator without manage pause the sandbox, and nothing else', async () => {
  await renderSandbox(project('active', member({ creator: true })));
  expect(await screen.findByLabelText(label('Pause project'))).toBeOnTheScreen();
  expect(screen.queryByLabelText(label('Update project sandbox'))).toBeNull();
  await screen.unmount();
  await renderSandbox(project('failed', member({ creator: true })));
  expect(await screen.findByText(/Agents work in here/)).toBeOnTheScreen();
  expect(screen.queryByLabelText(label('Repair project'))).toBeNull();
});

it('keeps every sandbox action for an administrator', async () => {
  await renderSandbox(
    project('active', { ...member({}), isAdministrator: true, canManage: true, canDelete: true }),
  );
  expect(await screen.findByLabelText(label('Pause project'))).toBeOnTheScreen();
  expect(screen.getByLabelText(label('Update project sandbox'))).toBeOnTheScreen();
  expect(await screen.findByLabelText(label('Rebuild project image'))).toBeOnTheScreen();
});

// One failed health request must not hide the action for as long as the page is open.
it('offers Rebuild once the server answers after a failed health request', async () => {
  const detail = project('active', { ...member({}), isAdministrator: true, canDelete: true });
  const getHealth = healthWithRebuild().mockRejectedValueOnce(new Error('offline'));
  mockCreateVerityClient.mockReturnValue(
    Object.assign(makeClient({ detail, getHealth }), {
      getProjectEgress: jest.fn().mockResolvedValue({ revision: 1, requests: {}, grants: [] }),
    }),
  );
  await render(<ProjectSandboxScreen />);
  expect(await screen.findByLabelText(label('Pause project'))).toBeOnTheScreen();
  expect(screen.queryByLabelText(label('Rebuild project image'))).toBeNull();
  expect(
    await screen.findByLabelText(label('Rebuild project image'), {}, { timeout: 4_000 }),
  ).toBeOnTheScreen();
});

// Observed: a rebuild started on one device left "Rebuild" enabled on another,
// and the second request failed while the first one went on.
it('disables Rebuild while the server reports a rebuild under way', async () => {
  const detail = project('active', {
    ...member({}),
    isAdministrator: true,
    canManage: true,
    canDelete: true,
  });
  detail.project.provisionWarning = PROJECT_IMAGE_REBUILDING_WARNING;
  await renderSandbox(detail);
  const button = await screen.findByLabelText(label('Rebuild project image'));
  expect(button.props.accessibilityState?.disabled).toBe(true);
});

it.each([
  ['a manager', member({ manage: true }), true],
  ['the creator', member({ creator: true }), true],
  ['a member who only works in it', member({}), false],
])('shows the Sandbox row to %s, or not', async (_who, viewer, shown) => {
  mockCreateVerityClient.mockReturnValue(makeClient({ detail: { ...makeDetail(), viewer } }));
  await render(<ProjectSettingsIndexScreen />);
  expect(await screen.findByText('Instructions')).toBeOnTheScreen();
  expect(screen.queryAllByLabelText(label('Sandbox'))).toHaveLength(shown ? 1 : 0);
});

it('locks Pause and Rebuild during a switch, says why, and suggests no repair', async () => {
  const detail = project('failed', {
    ...member({ manage: true, creator: true }),
    isAdministrator: true,
  });
  detail.project.sandboxUpdate!.lifecycle = {
    phase: 'switching',
    attemptId: 'attempt',
    revision: 2,
    phaseSince: Date.now(),
    targetVersion: '2.0.0',
    blockers: [],
    attention: { required: false },
    confirmation: 'snapshot',
  };
  await renderSandbox(detail);
  expect(await screen.findByLabelText(label('Pause project'))).toBeDisabled();
  expect(await screen.findByLabelText(label('Rebuild project image'))).toBeDisabled();
  expect(screen.getByText(/available again after the switch/)).toBeOnTheScreen();
  expect(screen.queryByLabelText(label('Repair project'))).toBeNull();
  expect(screen.queryByText(/Start failed/)).toBeNull();
});

it('keeps repair available for managers after a failed update', async () => {
  const detail = project('failed', member({ manage: true }));
  detail.project.sandboxUpdate!.lifecycle = {
    phase: 'failed',
    attemptId: 'attempt',
    revision: 2,
    phaseSince: Date.now(),
    targetVersion: '2.0.0',
    blockers: [],
    attention: { required: false },
    confirmation: 'snapshot',
  };
  await renderSandbox(detail);
  expect(await screen.findByLabelText(label('Repair project'))).toBeEnabled();
});

it('lets administrators repair a failed base sandbox when the update points to services', async () => {
  const detail = project('failed', { ...member({ manage: true }), isAdministrator: true });
  detail.project.imageRef = 'verity:base';
  detail.project.sandboxUpdate!.lifecycle = {
    phase: 'failed',
    attemptId: 'one',
    revision: 3,
    phaseSince: 100,
    targetVersion: null,
    blockers: [],
    attention: { required: true },
    primaryAction: 'services',
    confirmation: 'snapshot',
  };
  await renderSandbox(detail);
  expect(await screen.findByLabelText(label('Repair project'))).toBeEnabled();
});

it('retries a protected wake from its notice and clears it after success', async () => {
  const detail = project('failed', member({ manage: true }));
  detail.project.state = 'active';
  detail.project.lifecycleState = 'sleeping';
  detail.project.sandboxUpdate!.state = 'current';
  const reference = '11111111-2222-4333-8444-555555555555';
  detail.project.sandboxUpdate!.wakeFailure = {
    trigger: 'sandbox_wake',
    reason: 'network_protection',
    reference,
  };
  const wakeProject = jest.fn().mockResolvedValue({ ...detail.project, lifecycleState: 'active' });
  mockCreateVerityClient.mockReturnValue(
    Object.assign(makeClient({ detail, getHealth: healthWithRebuild() }), { wakeProject }),
  );
  await render(<ProjectSandboxScreen />);
  expect(await screen.findByText('Network protection unavailable')).toBeOnTheScreen();
  expect(
    screen.queryByText(/Update recovery failed|Update failed|A service did not restart/),
  ).toBeNull();
  expect(screen.getByLabelText(label('Start project'))).toBeEnabled();
  await fireEvent.press(screen.getByText('Sandbox couldn’t start'));
  expect(await screen.findByText(reference, { exact: false })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(wakeProject).toHaveBeenCalledWith(detail.project.id);
  expect(await screen.findByLabelText(/^Running(,|$)/)).toBeOnTheScreen();
  expect(screen.queryByText('Network protection unavailable')).toBeNull();
});

describe('an update that waits', () => {
  const waiting = (
    lifecycle: Partial<NonNullable<ProjectDetail['project']['sandboxUpdate']>['lifecycle']>,
  ) => {
    const detail = project('active', {
      ...member({ manage: true, creator: true }),
      isAdministrator: true,
    });
    detail.project.sandboxUpdate!.lifecycle = {
      phase: 'waiting',
      attemptId: 'attempt',
      revision: 2,
      phaseSince: Date.now(),
      targetVersion: '2.0.0',
      blockers: ['dev_server'],
      attention: { required: false },
      confirmation: 'snapshot',
      ...lifecycle,
    };
    return detail;
  };

  it('names the dev servers and confirms their restart before it updates', async () => {
    await renderSandbox(
      waiting({
        schedule: 'tonight',
        primaryAction: 'stop',
        activity: [
          { kind: 'dev_server', name: 'Website', previews: ['local', 'public'] },
          { kind: 'dev_server', name: 'API', needsApproval: true },
        ],
      }),
    );
    expect(await screen.findByText('Waiting for “Website” and “API”')).toBeOnTheScreen();
    expect(screen.getByText('Dev server · Local and public preview')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(label('Update project sandbox')));
    expect(await screen.findByText('Update now and restart dev servers?')).toBeOnTheScreen();
    expect(screen.getByText(/“API” uses protected secrets/)).toBeOnTheScreen();
  });

  it('retries a rebuild as a rebuild, never as a cached update', async () => {
    await renderSandbox(
      waiting({
        blockers: ['unknown'],
        request: 'rebuild',
        check: { state: 'timed_out', since: 0 },
        primaryAction: 'retry',
      }),
    );
    expect(await screen.findByText(/did not start the rebuild/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(label('Update project sandbox')));
    expect(await screen.findByText('Rebuild image?')).toBeOnTheScreen();
  });

  it('shows a running activity check as a wait with nothing to press', async () => {
    await renderSandbox(
      waiting({ blockers: ['unknown'], check: { state: 'checking', since: Date.now() } }),
    );
    expect(await screen.findByText('Waiting for activity check…')).toBeOnTheScreen();
    expect(screen.getByLabelText(label('Update project sandbox'))).toBeDisabled();
    expect(screen.queryByText(/Action failed/)).toBeNull();
  });
});

const FIREWALL_DOWN = [
  'docker start failed: Host control start failed (service_unreachable); execution outcome may be unknown',
  'Network protection service is unreachable. Try again once it responds. (socket_missing)',
];
const failedByFirewall = (error: string, administrator: boolean) => {
  const detail = project('failed', {
    ...member({ manage: true }),
    isAdministrator: administrator,
  });
  return { ...detail, project: { ...detail.project, provisionError: error } };
};

it.each(FIREWALL_DOWN)('names the firewall and offers one retry: %s', async (error) => {
  await renderSandbox(failedByFirewall(error, true));
  expect(await screen.findByText('Sandbox couldn’t start')).toBeOnTheScreen();
  expect(screen.getByText('Unreachable')).toBeOnTheScreen();
  expect(screen.getByLabelText(label('Try again'))).toBeOnTheScreen();
  expect(screen.queryByText('Protected')).toBeNull();
  expect(screen.queryByLabelText(label('Rebuild project image'))).toBeNull();
  expect(screen.queryByText(/Host control|socket_missing/)).toBeNull();
  await fireEvent.press(screen.getByLabelText('Firewall, Unreachable'));
  expect(mockPush).toHaveBeenCalledWith('/settings/network-protection');
});

it('does not send a member to server settings they cannot open', async () => {
  await renderSandbox(failedByFirewall(FIREWALL_DOWN[1]!, false));
  await fireEvent.press(await screen.findByText('Firewall'));
  expect(mockPush).not.toHaveBeenCalled();
});

// The Sandbox card reports a problem as one line and keeps the server's message
// behind it. What these tests guard: the raw message never lands on the page
// again, the sandbox's running state stays visible beside a failure, and a
// message from an older server still opens with whatever it can show.
import type { ProjectDetail } from '@verity/mobile';
import { sandboxNotice } from '@verity/mobile';
import { fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
jest.mock('../lib/homePreferences', () => ({ useNewDesignChoice: () => false }));

import ProjectSandboxScreen from '../app/project/[id]/settings/sandbox';
import { SandboxCard } from '../components/settings/SandboxCard';
import { healthWithRebuild, makeClient, makeDetail } from './support/projectHarness';
import {
  mockCreateVerityClient,
  resetSettingsHarness,
  setSearchParams,
} from './support/settingsHarness';

beforeEach(() => setSearchParams({ id: 'p/1' }));
afterEach(() => {
  resetSettingsHarness();
  jest.restoreAllMocks();
});

/** A refused rebuild as a server before the growth breakdown reports it. */
const REFUSED =
  'Sandbox image build failed at 2026-12-14 17:10 UTC: Build storage admission rejected: available 43 GiB and 51475107 free inodes; requires 42 GiB estimated growth plus 10 GiB reserve and 2000000 free inodes. Dependency operations hold 25769803776 bytes and 1000000 inodes. Retry after capacity is available or configure an estimate supported by bounded build measurements. Reclamation removed 0 container(s) and 0 image(s) (0.0 GiB apparent upper bound; exclusive layer bytes unavailable), plus 0.0 GiB of build cache.';

const running = { intent: 'ready' as const, label: 'Running' };

describe('sandbox card', () => {
  it('keeps a refused rebuild to one line beside the running state', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      viewer: { ...base.viewer, isAdministrator: true, canManage: true, canDelete: true },
      project: {
        ...base.project,
        state: 'active',
        imageRef: 'verity-devc-heey-global-verity:0123456789ab',
        provisionWarning: REFUSED,
      },
    };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail, getHealth: healthWithRebuild() }));
    await render(<ProjectSandboxScreen />);

    expect(await screen.findByText('Rebuild failed')).toBeOnTheScreen();
    expect(screen.getByText(/· not enough storage$/)).toBeOnTheScreen();
    // The failure is about the rebuild; the sandbox itself is still running.
    expect(screen.getByLabelText(/^Running(,|$)/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Pause project(,|$)/)).toBeOnTheScreen();
    expect(await screen.findByLabelText(/^Rebuild project image(,|$)/)).toBeOnTheScreen();
    // Nothing of the server's message is on the page itself.
    expect(screen.queryByText(/free inodes/)).toBeNull();
    expect(screen.queryByText(/Reclamation removed/)).toBeNull();
  });

  it('opens the figures first and the raw message only on request', async () => {
    const retry = jest.fn();
    await render(
      <SandboxCard
        status={running}
        needsRepair={false}
        notices={[{ notice: sandboxNotice('rebuild', REFUSED, { running: true }), retry }]}
        actions={[]}
      />,
    );
    await fireEvent.press(screen.getByText('Rebuild failed'));

    expect(
      await screen.findByText(
        'The server had too little free storage, so nothing was started. Your sandbox keeps running as before.',
      ),
    ).toBeOnTheScreen();
    for (const [title, figure] of [
      ['Free on the server', '43 GiB'],
      ['Needed', '52 GiB'],
      ['This operation', '18 GiB'],
      ['Dependency installs', '24 GiB'],
      ['Kept free as reserve', '10 GiB'],
    ]) {
      expect(screen.getByText(title!)).toBeOnTheScreen();
      expect(screen.getByText(figure!)).toBeOnTheScreen();
    }
    expect(
      screen.getByText('Cleanup ran first and found nothing it could remove.'),
    ).toBeOnTheScreen();
    expect(screen.queryByText(REFUSED)).toBeNull();
    await fireEvent.press(screen.getByText('Technical details'));
    expect(await screen.findByText(REFUSED)).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledTimes(1);
    // Retrying closes the sheet, so the result is read on the card.
    expect(screen.queryByText('Free on the server')).toBeNull();
  });

  it('opens a message it cannot read with the message alone and no retry it was not given', async () => {
    await render(
      <SandboxCard
        status={{ intent: 'needsSetup', label: 'Needs repair' }}
        needsRepair
        notices={[{ notice: sandboxNotice('start', 'docker: image pull failed. Check access.') }]}
        actions={[]}
      />,
    );
    await fireEvent.press(screen.getByText('Start failed'));
    expect(await screen.findByText('Technical details')).toBeOnTheScreen();
    expect(screen.queryByText('Free on the server')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('keeps the open sheet on its own problem when the list changes under it', async () => {
    const rebuild = jest.fn();
    const start = jest.fn();
    const refused = { notice: sandboxNotice('rebuild', REFUSED), retry: rebuild };
    const view = await render(
      <SandboxCard status={running} needsRepair={false} notices={[refused]} actions={[]} />,
    );
    await fireEvent.press(screen.getByText('Rebuild failed'));
    // The project is read again and another problem now comes first.
    await view.rerender(
      <SandboxCard
        status={running}
        needsRepair={false}
        notices={[{ notice: sandboxNotice('start', 'pull failed.'), retry: start }, refused]}
        actions={[]}
      />,
    );
    expect(screen.getByText('Free on the server')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    // Not the first problem's action: a position would have started the sandbox.
    expect(rebuild).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });

  it('says that a failed sandbox failed even when the server gave no reason', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      project: { ...base.project, state: 'failed', provisionError: null },
    };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail }));
    await render(<ProjectSandboxScreen />);
    expect(await screen.findByText('Start failed')).toBeOnTheScreen();
    expect(screen.getByText('The last provisioning attempt failed.')).toBeOnTheScreen();
  });

  it('does not draw the badge as assured beside a warning about the sandbox', async () => {
    const tone = () => screen.getByTestId('sandbox-hero').props.accessibilityValue.text;
    const card = (notices: Parameters<typeof SandboxCard>[0]['notices'], needsRepair = false) => (
      <SandboxCard status={running} needsRepair={needsRepair} notices={notices} actions={[]} />
    );
    const view = await render(card([]));
    expect(tone()).toBe('ready');
    // A refused rebuild changes nothing about the running sandbox.
    await view.rerender(card([{ notice: sandboxNotice('rebuild', REFUSED) }]));
    expect(tone()).toBe('ready');
    // A green lock above "boundary attestation failed" would claim what the
    // line below it takes back.
    for (const kind of ['warning', 'verification'] as const) {
      await view.rerender(card([{ notice: sandboxNotice(kind, 'Boundary attestation failed.') }]));
      expect(tone()).toBe('neutral');
    }
    await view.rerender(card([], true));
    expect(tone()).toBe('neutral');
  });

  it('shows the version only while no update is offered', async () => {
    const view = await render(
      <SandboxCard
        status={running}
        needsRepair={false}
        notices={[]}
        actions={[]}
        version="Version v4.131.1 · up to date"
      />,
    );
    expect(screen.getByText('Version v4.131.1 · up to date')).toBeOnTheScreen();
    await view.rerender(
      <SandboxCard
        status={running}
        needsRepair={false}
        notices={[]}
        update={{ title: 'Update pending', detail: 'v4.131.1 → v4.132.0' }}
        actions={[]}
        version="Version v4.131.1 · up to date"
      />,
    );
    // Beside an offered update the current version is already in its line; a
    // second "up to date" below it would contradict the offer.
    expect(screen.queryByText('Version v4.131.1 · up to date')).toBeNull();
    expect(screen.getByText('v4.131.1 → v4.132.0')).toBeOnTheScreen();
    // No button without an action: a member who may not update sees the fact only.
    expect(screen.queryByLabelText(/^Update project sandbox(,|$)/)).toBeNull();
  });

  it('names the queue position instead of the generic rebuilding line', async () => {
    const base = makeDetail();
    const detail: ProjectDetail = {
      ...base,
      viewer: { ...base.viewer, isAdministrator: true, canManage: true, canDelete: true },
      project: {
        ...base.project,
        state: 'active',
        sandboxUpdate: {
          state: 'available',
          kind: 'normal',
          category: 'software',
          reason: null,
          current: 'old',
          target: 'new',
          currentVersion: 'v4.135.0',
          currentRevision: null,
          targetVersion: 'v4.135.1',
          targetRevision: null,
          selfRepair: 'converging',
          turnBlocked: false,
          blockedBy: [],
          lastRepairFailure: null,
          progress: { phase: 'queued', ahead: 2, since: '2026-12-21T20:55:00.000Z' },
        },
      },
    };
    mockCreateVerityClient.mockReturnValue(makeClient({ detail, getHealth: healthWithRebuild() }));
    await render(<ProjectSandboxScreen />);

    expect(await screen.findByText('Update queued')).toBeOnTheScreen();
    expect(screen.getByText(/^2 builds are ahead of this one\./)).toBeOnTheScreen();
    expect(screen.queryByText(/Verity is rebuilding this sandbox/)).toBeNull();
    // Pause and Rebuild stay where they always are.
    expect(screen.getByLabelText(/^Pause project(,|$)/)).toBeOnTheScreen();
  });

  it('gives a long update action its own row below the text', async () => {
    await render(
      <SandboxCard
        status={running}
        needsRepair={false}
        notices={[]}
        update={{
          title: 'Update waiting for a turn to finish',
          action: {
            label: 'Stop turn and update now',
            loading: false,
            disabled: false,
            onPress: () => undefined,
            below: true,
          },
        }}
        actions={[{ label: 'Pause', icon: 'pause', onPress: () => undefined }]}
      />,
    );
    expect(screen.getByText('Stop turn and update now')).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Update project sandbox(,|$)/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Pause(,|$)/)).toBeOnTheScreen();
  });
});

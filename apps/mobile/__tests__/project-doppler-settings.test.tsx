import { VerityApiError } from '@verity/mobile';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());

import ProjectServicesScreen from '../app/project/[id]/settings/services';
import { dopplerBinding, dopplerConnection, makeClient } from './support/projectHarness';
import {
  mockCreateVerityClient,
  refocus,
  resetSettingsHarness,
  setSearchParams,
} from './support/settingsHarness';

afterEach(() => {
  resetSettingsHarness();
  jest.restoreAllMocks();
});

describe('project Doppler settings', () => {
  it('lets a member connect, replace and disconnect tokens without managing bindings', async () => {
    const platform = {
      connectionId: 'platform',
      label: 'Platform',
      bindings: ['portal/prd'],
      connected: true,
      updatedAt: null,
      usesInstanceToken: false,
    };
    const payments = {
      connectionId: 'payments',
      label: 'Payments',
      bindings: ['billing/dev'],
      connected: false,
      updatedAt: null,
      usesInstanceToken: false,
    };
    let tokens = [platform, payments];
    const personalTokens = jest.fn(async () => ({ canManageBindings: false, connections: tokens }));
    const connectPersonalToken = jest.fn(async (_id: string, connectionId: string) => {
      tokens = tokens.map((entry) =>
        entry.connectionId === connectionId ? { ...entry, connected: true } : entry,
      );
      return personalTokens();
    });
    const disconnectPersonalToken = jest.fn(async (_id: string, connectionId: string) => {
      tokens = tokens.map((entry) =>
        entry.connectionId === connectionId ? { ...entry, connected: false } : entry,
      );
    });
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        doppler: {
          listBindings: jest.fn().mockResolvedValue([
            dopplerBinding(),
            dopplerBinding({
              id: 'b2',
              connectionId: 'payments',
              connectionLabel: 'Payments',
              dopplerProject: 'billing',
              dopplerConfig: 'dev',
              isDefault: false,
            }),
          ]),
          personalTokens,
          disconnectPersonalToken,
          connectPersonalToken,
        },
      }),
    );
    setSearchParams({ id: 'p/1', section: 'doppler' });
    await render(<ProjectServicesScreen />);

    expect(await screen.findByText('Your token saved')).toBeOnTheScreen();
    expect(screen.getByText('Connect your token')).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Add binding/)).toBeNull();
    expect(screen.queryByLabelText(/^Manage portal/)).toBeNull();

    await fireEvent.press(screen.getByLabelText(/^Payments.*Connect your token/));
    await fireEvent.changeText(
      await screen.findByLabelText(/^Your Doppler token/),
      'dp.st.billing',
    );
    await fireEvent.press(screen.getByLabelText(/^Validate and connect/));
    await waitFor(() =>
      expect(connectPersonalToken).toHaveBeenCalledWith('p/1', 'payments', 'dp.st.billing'),
    );

    await fireEvent.press(await screen.findByLabelText(/^Platform.*Your token saved/));
    await fireEvent.changeText(
      await screen.findByLabelText(/^New Doppler token/),
      'dp.st.replacement',
    );
    await fireEvent.press(screen.getByLabelText(/^Validate and replace/));
    await waitFor(() =>
      expect(connectPersonalToken).toHaveBeenCalledWith('p/1', 'platform', 'dp.st.replacement'),
    );

    await fireEvent.press(await screen.findByLabelText(/^Platform.*Your token saved/));
    await fireEvent.press(await screen.findByLabelText(/^Disconnect token/));
    await waitFor(() => expect(disconnectPersonalToken).toHaveBeenCalledWith('p/1', 'platform'));
    expect(await screen.findByLabelText(/^Platform.*Connect your token/)).toBeOnTheScreen();
  });

  it.each(['single', 'multiple', 'same labels'])('adds a binding with %s', async (scenario) => {
    const multiple = scenario !== 'single';
    const connectionId = multiple ? 'payments' : 'platform';
    const listConnections = jest.fn().mockResolvedValue(
      multiple
        ? [
            dopplerConnection(),
            dopplerConnection({
              id: 'payments',
              label: scenario === 'same labels' ? 'Platform' : 'Payments',
              workplaceName: 'Northstar Finance',
            }),
          ]
        : [dopplerConnection()],
    );
    const addBinding = jest.fn().mockResolvedValue(dopplerBinding({ id: 'b2', isDefault: false }));
    const listDopplerProjects = jest.fn().mockResolvedValue({
      projects: [{ slug: 'billing', name: 'Billing' }],
      connectionRevision: 'browse-revision',
    });
    const listDopplerConfigs = jest
      .fn()
      .mockResolvedValue({ configs: [{ name: 'dev' }], connectionRevision: 'browse-revision' });
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        listDopplerProjects,
        listDopplerConfigs,
        doppler: { addBinding, listConnections },
      }),
    );
    setSearchParams({ id: 'p/1', section: 'doppler' });
    await render(<ProjectServicesScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Add binding(,|$)/));
    if (multiple) {
      const payments = await screen.findByLabelText(
        scenario === 'same labels' ? 'Platform · Northstar Finance' : 'Payments',
      );
      expect(listDopplerProjects).not.toHaveBeenCalled();
      await fireEvent.press(payments);
    }
    await waitFor(() => expect(listDopplerProjects).toHaveBeenCalledWith(connectionId));
    await fireEvent.press(await screen.findByLabelText(/^billing(,|$)/));
    await waitFor(() => expect(listDopplerConfigs).toHaveBeenCalledWith('billing', connectionId));
    await fireEvent.press(await screen.findByLabelText(/^dev(,|$)/));
    expect(
      await screen.findByText('The first binding becomes the default. Agents can use API_KEY.'),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getAllByLabelText(/^Add binding(,|$)/).at(-1)!);
    await waitFor(() =>
      expect(addBinding).toHaveBeenCalledWith('p/1', {
        connectionId,
        dopplerProject: 'billing',
        dopplerConfig: 'dev',
        connectionRevision: 'browse-revision',
      }),
    );
  });

  it('refreshes personal token status when returning to project settings', async () => {
    let connected = true;
    const personalTokens = jest.fn(async () => ({
      canManageBindings: false,
      connections: [
        {
          connectionId: 'platform',
          label: 'Platform',
          bindings: ['portal/prd'],
          connected,
          updatedAt: null,
          usesInstanceToken: false,
        },
      ],
    }));
    mockCreateVerityClient.mockReturnValue(makeClient({ doppler: { personalTokens } }));
    setSearchParams({ id: 'p/1', section: 'doppler' });
    await render(<ProjectServicesScreen />);

    expect(await screen.findByText('Your token saved')).toBeOnTheScreen();
    connected = false;
    await act(() => refocus());
    expect(await screen.findByText('Connect your token')).toBeOnTheScreen();
  });

  it('can recover binding management after a failed token status request', async () => {
    const personalTokens = jest
      .fn()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue({ connections: [], canManageBindings: true });
    mockCreateVerityClient.mockReturnValue(makeClient({ doppler: { personalTokens } }));
    setSearchParams({ id: 'p/1', section: 'doppler' });
    await render(<ProjectServicesScreen />);

    expect(await screen.findByText('Could not load your Doppler tokens.')).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Add binding/)).toBeNull();
    await fireEvent.press(screen.getByLabelText(/^Retry loading tokens/));
    expect(await screen.findByLabelText(/^Add binding/)).toBeOnTheScreen();
  });

  it('retries project and config requests for the selected connection', async () => {
    const listDopplerProjects = jest
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ projects: [{ slug: 'portal', name: 'Portal' }] });
    const listDopplerConfigs = jest
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ configs: [{ name: 'prd' }] });
    mockCreateVerityClient.mockReturnValue(makeClient({ listDopplerProjects, listDopplerConfigs }));
    setSearchParams({ id: 'p/1', section: 'doppler' });
    await render(<ProjectServicesScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Add binding/));
    expect(await screen.findByText('Could not load Doppler projects')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/^Retry/));
    await fireEvent.press(await screen.findByLabelText(/^portal(,|$)/));
    expect(await screen.findByText('Could not load Doppler configs')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/^Retry/));
    expect(await screen.findByLabelText(/^prd(,|$)/)).toBeOnTheScreen();
    expect(listDopplerProjects).toHaveBeenLastCalledWith('platform');
    expect(listDopplerConfigs).toHaveBeenLastCalledWith('portal', 'platform');
  });

  it('leaves existing bindings visible when the picker has only tokenless connections', async () => {
    const listDopplerProjects = jest.fn();
    const listConnections = jest.fn().mockResolvedValue([dopplerConnection({ hasToken: false })]);
    const listBindings = jest.fn().mockResolvedValue([dopplerBinding()]);
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        listDopplerProjects,
        doppler: { listConnections, listBindings },
      }),
    );
    setSearchParams({ id: 'p/1', section: 'doppler' });
    await render(<ProjectServicesScreen />);

    expect(await screen.findByText('portal/prd')).toBeOnTheScreen();
    await fireEvent.press(await screen.findByLabelText(/^Add binding/));
    expect(await screen.findByText('No Doppler connections available')).toBeOnTheScreen();
    expect(screen.getByText(/Add an instance token/)).toBeOnTheScreen();
    expect(listDopplerProjects).not.toHaveBeenCalled();
  });

  it.each(['projects', 'configs'])('explains an empty %s response', async (lookup) => {
    const listDopplerProjects = jest.fn().mockResolvedValue({
      projects: lookup === 'projects' ? [] : [{ slug: 'portal', name: 'Portal' }],
    });
    const listDopplerConfigs = jest.fn().mockResolvedValue({ configs: [] });
    const listConnections = jest
      .fn()
      .mockResolvedValue([
        dopplerConnection({ id: 'personal', hasToken: false }),
        dopplerConnection(),
      ]);
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        listDopplerProjects,
        listDopplerConfigs,
        doppler: { listConnections },
      }),
    );
    setSearchParams({ id: 'p/1', section: 'doppler' });
    await render(<ProjectServicesScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Add binding/));
    if (lookup === 'configs') await fireEvent.press(await screen.findByLabelText(/^portal(,|$)/));
    expect(
      await screen.findByText(`returned no Doppler ${lookup}.`, { exact: false }),
    ).toBeOnTheScreen();
    expect(listDopplerProjects).toHaveBeenCalledWith('platform');
    expect(screen.getAllByLabelText(/^Add binding/).at(-1)).toBeDisabled();
  });

  it('sets another binding as the default and removes one after confirming', async () => {
    const setDefaultBinding = jest.fn().mockResolvedValue([]);
    const removeBinding = jest.fn().mockResolvedValue(undefined);
    mockCreateVerityClient.mockReturnValue(
      makeClient({
        doppler: {
          listBindings: jest
            .fn()
            .mockResolvedValue([
              dopplerBinding(),
              dopplerBinding({ id: 'b2', dopplerConfig: 'stg', isDefault: false }),
            ]),
          setDefaultBinding,
          removeBinding,
        },
      }),
    );
    setSearchParams({ id: 'p/1', section: 'doppler' });
    await render(<ProjectServicesScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Manage portal\/stg(,|$)/));
    expect(
      screen.getByText('Agents then write API_KEY instead of portal/stg/API_KEY'),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/^Set as default/));
    await waitFor(() => expect(setDefaultBinding).toHaveBeenCalledWith('p/1', 'b2'));

    await fireEvent.press(await screen.findByLabelText(/^Manage portal\/prd(,|$)/));
    // The default has nothing to become.
    expect(screen.queryByLabelText(/^Set as default/)).toBeNull();
    await fireEvent.press(screen.getByLabelText(/^Remove binding(,|$)/));
    expect(
      await screen.findByText(/The oldest remaining binding becomes the default/),
    ).toBeOnTheScreen();
    expect(removeBinding).not.toHaveBeenCalled();
    await fireEvent.press(screen.getAllByLabelText(/^Remove binding(,|$)/).at(-1)!);
    await waitFor(() => expect(removeBinding).toHaveBeenCalledWith('p/1', 'b1', true));
  });

  it('confirms again if the binding became the default after the removal dialog opened', async () => {
    const binding = dopplerBinding({ isDefault: false });
    const listBindings = jest.fn().mockResolvedValue([binding]);
    const removeBinding = jest
      .fn()
      .mockRejectedValueOnce(new VerityApiError(409, 'The default binding changed'))
      .mockResolvedValue(undefined);
    mockCreateVerityClient.mockReturnValue(
      makeClient({ doppler: { listBindings, removeBinding } }),
    );
    setSearchParams({ id: 'p/1', section: 'doppler' });
    await render(<ProjectServicesScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Manage portal/));
    await fireEvent.press(screen.getByLabelText(/^Remove binding/));
    expect(
      await screen.findByText('Agents can no longer read secrets written as portal/prd/NAME.'),
    ).toBeOnTheScreen();
    listBindings.mockResolvedValue([{ ...binding, isDefault: true }]);
    await fireEvent.press(screen.getByLabelText(/^Remove binding/));

    expect(
      await screen.findByText(/The oldest remaining binding becomes the default/),
    ).toBeOnTheScreen();
    expect(screen.getByText(/Review the updated details and confirm again/)).toBeOnTheScreen();
    expect(removeBinding).toHaveBeenCalledTimes(1);
    expect(removeBinding).toHaveBeenNthCalledWith(1, 'p/1', 'b1', false);
    await fireEvent.press(screen.getByLabelText(/^Remove binding/));
    await waitFor(() => expect(removeBinding).toHaveBeenNthCalledWith(2, 'p/1', 'b1', true));
  });
});

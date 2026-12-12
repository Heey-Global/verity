import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
import type { RateLimitNotice, VerityClient } from '@verity/mobile';
import { Alert } from 'react-native';

import { EngineSwitcherSheet } from '../components/session/SessionSwitchers';
import { useSessionAccounts } from '../hooks/useSessionAccounts';

const account = (id: string, label: string | null, patch: Record<string, unknown> = {}) => ({
  id,
  provider: 'claude',
  baseUrl: null,
  models: [],
  updatedAt: '2026-11-13',
  label,
  managed: false,
  isDefault: false,
  ...patch,
});
const later = Math.floor(Date.now() / 1000) + 3_600;
const blocked: RateLimitNotice = {
  resetsAt: later,
  window: 'five_hour',
  providerLabel: 'Claude',
  level: 'blocked',
};

function client(): VerityClient {
  return {
    listProviderConnections: jest.fn().mockResolvedValue({
      connections: [
        account('max20', 'Max 20x', { managed: true, isDefault: true }),
        account('max5', 'Max 5x', { managed: true }),
        account('pro', 'Pro'),
        account('codex', 'Plus', { provider: 'codex', isDefault: true }),
      ],
      usesInstanceLogins: false,
    }),
    listProviderLimits: jest.fn().mockResolvedValue([
      {
        status: 'rejected',
        window: 'five_hour',
        resetsAt: later,
        providerLabel: 'Claude',
        account: { id: 'max5', label: 'Max 5x', managed: true, isDefault: false },
      },
    ]),
  } as unknown as VerityClient;
}

describe('the session’s AI accounts', () => {
  it('groups the model’s provider by account, the default chosen when none was picked', async () => {
    const api = client();
    const { result } = await renderHook(() =>
      useSessionAccounts({
        client: api,
        model: 'claude-opus-5-5',
        chosen: undefined,
        refresh: true,
        notice: null,
        switchModel: jest.fn(),
      }),
    );
    await waitFor(() => expect(result.current.picker).toBeDefined());
    expect(result.current.picker).toEqual({
      engine: 'Claude',
      items: [
        { id: 'max20', label: 'Max 20x · Managed · Default', selected: true, limitReached: false },
        { id: 'max5', label: 'Max 5x · Managed', selected: false, limitReached: true },
        { id: 'pro', label: 'Pro · Personal', selected: false, limitReached: false },
      ],
    });
    expect(result.current.changes('max20')).toBe(false);
    expect(result.current.changes('pro')).toBe(true);
    expect(result.current.changes(undefined)).toBe(false);
  });

  // A Claude account stays chosen when the person switches to a Codex model; the
  // server then runs Codex turns on the default. Marking nothing would make every
  // pick look like a change, and the default would never read as the one in use.
  it('marks the default when the chosen account belongs to another provider', async () => {
    const codex = (id: string, isDefault: boolean) =>
      account(id, id, { provider: 'codex', isDefault });
    const accounts = {
      ...client(),
      listProviderConnections: jest.fn().mockResolvedValue({
        connections: [account('pro', 'Pro'), codex('plus', true), codex('team', false)],
        usesInstanceLogins: false,
      }),
    } as unknown as VerityClient;
    const { result } = await renderHook(() =>
      useSessionAccounts({
        client: accounts,
        model: 'codex/gpt-5.5',
        chosen: 'pro',
        refresh: true,
        notice: null,
        switchModel: jest.fn(),
      }),
    );
    await waitFor(() => expect(result.current.picker).toBeDefined());
    expect(result.current.picker?.items.map((item) => [item.id, item.selected])).toEqual([
      ['plus', true],
      ['team', false],
    ]);
    expect(result.current.changes('plus')).toBe(false);
  });

  // Picking the default must clear the session's choice, not pin that account by
  // id: pinned, the session would stay on it after the person changes their
  // default, and the app would offer no way back to following it.
  it('follows the default again when the default is picked', async () => {
    const switchModel = jest.fn();
    const api = client();
    const { result } = await renderHook(() =>
      useSessionAccounts({
        client: api,
        model: 'claude-opus-5-5',
        chosen: 'pro',
        refresh: true,
        notice: null,
        switchModel,
      }),
    );
    await waitFor(() => expect(result.current.picker).toBeDefined());
    expect(result.current.changes('max20')).toBe(true);
    result.current.switchTo('claude-opus-5-5', 'max20');
    // `from` names the account left, so the session files its limit under it.
    expect(switchModel).toHaveBeenLastCalledWith('claude-opus-5-5', null, 'pro');
    result.current.switchTo('claude-opus-5-5', 'max5');
    expect(switchModel).toHaveBeenLastCalledWith('claude-opus-5-5', 'max5', 'pro');
    result.current.switchTo('codex/gpt-5.5');
    expect(switchModel).toHaveBeenLastCalledWith('codex/gpt-5.5');
  });

  // Older versions pinned the default by id on every pick; such a session must
  // still find its way back to following the default.
  it('lets a session pinned to the default by id follow the default again', async () => {
    const switchModel = jest.fn();
    const api = client();
    const { result } = await renderHook(() =>
      useSessionAccounts({
        client: api,
        model: 'claude-opus-5-5',
        chosen: 'max20',
        refresh: true,
        notice: null,
        switchModel,
      }),
    );
    await waitFor(() => expect(result.current.picker).toBeDefined());
    expect(result.current.changes('max20')).toBe(true);
    result.current.switchTo('claude-opus-5-5', 'max20');
    // Sent to clear the pin; the limit stays filed as the default's.
    expect(switchModel).toHaveBeenLastCalledWith('claude-opus-5-5', null, null);
    // Leaving it for another account files its limit as the default's, where the
    // way back (null) looks for it.
    result.current.switchTo('claude-opus-5-5', 'pro');
    expect(switchModel).toHaveBeenLastCalledWith('claude-opus-5-5', 'pro', null);
  });

  // Two unnamed accounts of one provider would both read "Claude · Personal",
  // leaving the person to guess which one a pick or the banner means.
  it('tells unnamed accounts apart in the picker and the banner', async () => {
    const accounts = {
      ...client(),
      listProviderConnections: jest.fn().mockResolvedValue({
        connections: [account('a1b2c3d4', null, { isDefault: true }), account('e5f6a7b8', null)],
        usesInstanceLogins: false,
      }),
      listProviderLimits: jest.fn().mockResolvedValue([]),
    } as unknown as VerityClient;
    const { result } = await renderHook(() =>
      useSessionAccounts({
        client: accounts,
        model: 'claude-opus-5-5',
        chosen: undefined,
        refresh: true,
        notice: blocked,
        switchModel: jest.fn(),
      }),
    );
    await waitFor(() => expect(result.current.picker).toBeDefined());
    expect(result.current.picker?.items.map((item) => item.label)).toEqual([
      'Claude (a1b2) · Personal · Default',
      'Claude (e5f6) · Personal',
    ]);
    expect(result.current.limitAction?.label).toBe('Use Claude (e5f6)');
  });

  // The offer must skip the account at its limit as well as the one in use;
  // offering either would only move the person onto another refusal.
  it('offers another account with room when the one in use reached its limit', async () => {
    const switchTo = jest.fn();
    const api = client();
    const { result } = await renderHook(() =>
      useSessionAccounts({
        client: api,
        model: 'claude-opus-5-5',
        chosen: 'max20',
        refresh: false,
        notice: blocked,
        switchModel: switchTo,
      }),
    );
    await waitFor(() => expect(result.current.limitAction).toBeDefined());
    expect(result.current.limitAction?.label).toBe('Use Pro');
    result.current.limitAction?.onPress();
    expect(switchTo).toHaveBeenCalledWith('claude-opus-5-5', 'pro', null);
  });

  // The banner switches the account the running turn uses; like the picker it
  // must ask before stopping that turn.
  it('asks before the offer interrupts a running turn', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const switchTo = jest.fn();
    const api = client();
    const { result } = await renderHook(() =>
      useSessionAccounts({
        client: api,
        model: 'claude-opus-5-5',
        chosen: 'max20',
        refresh: false,
        notice: blocked,
        running: true,
        switchModel: switchTo,
      }),
    );
    await waitFor(() => expect(result.current.limitAction).toBeDefined());
    result.current.limitAction?.onPress();
    expect(switchTo).not.toHaveBeenCalled();
    const buttons = alert.mock.calls[0]![2]!;
    buttons.find((button) => button.text === 'Switch anyway')?.onPress?.();
    expect(switchTo).toHaveBeenCalledWith('claude-opus-5-5', 'pro', null);
    alert.mockRestore();
  });

  it('offers nothing for a provider the person has one account of', async () => {
    const api = client();
    const { result } = await renderHook(() =>
      useSessionAccounts({
        client: api,
        model: 'codex/default',
        chosen: undefined,
        refresh: false,
        notice: { ...blocked, providerLabel: 'Codex' },
        switchModel: jest.fn(),
      }),
    );
    // Only once both reads answered: before that the picker is empty anyway.
    await waitFor(() => expect(api.listProviderLimits).toHaveBeenCalled());
    await act(async () => undefined);
    expect(result.current.picker).toBeUndefined();
    expect(result.current.limitAction).toBeUndefined();
  });

  it('reports the account a model was picked under', async () => {
    const onPick = jest.fn();
    await render(
      <EngineSwitcherSheet
        loading={false}
        error={undefined}
        models={['claude-opus-5-5']}
        modelOrder={['claude-opus-5-5']}
        moreModels={[]}
        selected="claude-opus-5-5"
        busy={false}
        rateLimitNotice={null}
        accounts={{
          engine: 'Claude',
          items: [
            { id: 'max20', label: 'Max 20x · Managed', selected: true, limitReached: false },
            { id: 'pro', label: 'Pro · Personal', selected: false, limitReached: false },
          ],
        }}
        onPick={onPick}
        onClose={jest.fn()}
      />,
    );
    expect(screen.getByText('Claude · Pro · Personal')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/on Pro · Personal$/));
    expect(onPick).toHaveBeenCalledWith('claude-opus-5-5', 'pro');
  });

  it('switches from Claude to the exact OpenCode provider for overlapping model names', async () => {
    const api = {
      listProviderConnections: jest.fn().mockResolvedValue({
        connections: [
          account('personal', null, {
            provider: 'opencode',
            baseUrl: 'https://gateway.test',
            isDefault: true,
          }),
          account('shared', null, {
            provider: 'opencode',
            baseUrl: 'https://gateway.test',
            managed: true,
          }),
        ],
        openCodeNamedAccounts: true,
      }),
      listProviderLimits: jest.fn().mockResolvedValue([]),
    } as unknown as VerityClient;
    const switchModel = jest.fn();
    const { result } = await renderHook(() =>
      useSessionAccounts({
        client: api,
        model: 'claude-opus-5-5',
        chosen: undefined,
        refresh: true,
        notice: null,
        switchModel,
      }),
    );
    await waitFor(() => expect(result.current.picker?.openCodeGroups).toHaveLength(2));
    const models = [
      'claude-opus-5-5',
      'verity/common',
      'verity-personal/common',
      'verity-shared/common',
      'verity-shared/shared-only',
    ];
    await render(
      <EngineSwitcherSheet
        loading={false}
        error={undefined}
        models={models}
        modelOrder={models}
        moreModels={[]}
        selected={models[0]}
        busy={false}
        rateLimitNotice={null}
        accounts={result.current.picker}
        onPick={result.current.switchTo}
        onClose={jest.fn()}
      />,
    );
    expect(screen.getAllByText('common')).toHaveLength(2);
    expect(screen.getAllByText('shared-only')).toHaveLength(1);
    expect(screen.getByText('OpenCode · gateway.test (1) · Personal')).toBeOnTheScreen();
    expect(screen.getByText('OpenCode · gateway.test (2) · Managed')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/Use model common, .* on gateway\.test \(2\)/));
    expect(switchModel).toHaveBeenCalledWith('verity-shared/common');
  });
});

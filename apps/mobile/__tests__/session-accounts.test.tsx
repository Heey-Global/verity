import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
import type { RateLimitNotice, VerityClient } from '@verity/mobile';

import { EngineSwitcherSheet } from '../components/session/SessionSwitchers';
import { useSessionAccounts } from '../hooks/useSessionAccounts';

const account = (id: string, label: string, patch: Record<string, unknown> = {}) => ({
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
    const { result } = renderHook(() =>
      useSessionAccounts({
        client: client(),
        model: 'claude-opus-5-5',
        chosen: undefined,
        refresh: true,
        notice: null,
        switchTo: jest.fn(),
      }),
    );
    await waitFor(() => expect(result.current.picker).toBeDefined());
    expect(result.current.picker).toEqual({
      engine: 'Claude',
      items: [
        { id: 'max20', label: 'Max 20x · Managed', selected: true, limitReached: false },
        { id: 'max5', label: 'Max 5x · Managed', selected: false, limitReached: true },
        { id: 'pro', label: 'Pro · Personal', selected: false, limitReached: false },
      ],
    });
    expect(result.current.changes('max20')).toBe(false);
    expect(result.current.changes('pro')).toBe(true);
    expect(result.current.changes(undefined)).toBe(false);
  });

  // The offer must skip the account at its limit as well as the one in use;
  // offering either would only move the person onto another refusal.
  it('offers another account with room when the one in use reached its limit', async () => {
    const switchTo = jest.fn();
    const { result } = renderHook(() =>
      useSessionAccounts({
        client: client(),
        model: 'claude-opus-5-5',
        chosen: 'max20',
        refresh: false,
        notice: blocked,
        switchTo,
      }),
    );
    await waitFor(() => expect(result.current.limitAction).toBeDefined());
    expect(result.current.limitAction?.label).toBe('Use Pro');
    result.current.limitAction?.onPress();
    expect(switchTo).toHaveBeenCalledWith('claude-opus-5-5', 'pro');
  });

  it('offers nothing for a provider the person has one account of', async () => {
    const { result } = renderHook(() =>
      useSessionAccounts({
        client: client(),
        model: 'codex/default',
        chosen: undefined,
        refresh: false,
        notice: { ...blocked, providerLabel: 'Codex' },
        switchTo: jest.fn(),
      }),
    );
    await waitFor(() => expect(result.current.picker).toBeUndefined());
    expect(result.current.limitAction).toBeUndefined();
  });

  it('reports the account a model was picked under', () => {
    const onPick = jest.fn();
    render(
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
    fireEvent.press(screen.getByLabelText(/on Pro · Personal$/));
    expect(onPick).toHaveBeenCalledWith('claude-opus-5-5', 'pro');
  });
});

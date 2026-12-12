// Which of the person's AI accounts their turns in a session run on (ADR 0023
// §3a): the accounts the model picker groups by, and — when the account in use
// reached its limit — another of the same provider that still has room.
import {
  accountDisplayName,
  engineLabel,
  type ProviderConnections,
  type RateLimitNotice,
  type VerityClient,
} from '@verity/mobile';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert } from 'react-native';

import type { EngineAccounts } from '../components/session/SessionSwitchers';
import { openCodeConnectionLabels } from '../lib/openCodeConnectionLabels';

type Connection = ProviderConnections['connections'][number];
type ProviderLimitSummary = Awaited<ReturnType<VerityClient['listProviderLimits']>>[number];

const PROVIDER_BY_ENGINE: Record<string, Connection['provider']> = {
  Claude: 'claude',
  Codex: 'codex',
  OpenCode: 'opencode',
};

/** An account's name with whose it is, and whether new sessions start on it. */
function accountName(connection: Connection, engine: string): string {
  const name = accountDisplayName(connection, engine, true);
  const owner = connection.managed ? 'Managed' : 'Personal';
  return `${name} · ${owner}${connection.isDefault ? ' · Default' : ''}`;
}

/** Whether a quota reading of this account says it cannot take a turn now. */
function atLimit(limits: readonly ProviderLimitSummary[], id: string, nowSeconds: number) {
  return limits.some(
    (limit) =>
      limit.account?.id === id &&
      limit.status !== 'allowed' &&
      limit.status !== 'allowed_warning' &&
      limit.resetsAt > nowSeconds &&
      (limit.scope === undefined || limit.scope === 'all_models'),
  );
}

export interface SessionAccountChoice {
  usesInstanceLogins?: boolean | undefined;
  /** The picker's account groups, with fewer than two accounts none; absent
   *  when there is nothing to show beside the headings either. */
  picker: EngineAccounts | undefined;
  /** Whether picking `account` would change the account the turns run on. */
  changes: (account: string | undefined) => boolean;
  /** The limit banner's offer of another account with room. */
  limitAction: { label: string; onPress: () => void } | undefined;
  /** Apply a pick from the picker; picking the default follows the default again. */
  switchTo: (model: string, account?: string) => void;
}

/**
 * The person's accounts for the session's model. `chosen` is the account they
 * picked in this session (absent: their default).
 * Accounts and limits are read again whenever the picker opens or a limit shows.
 */
export function useSessionAccounts({
  client,
  model,
  chosen,
  refresh,
  notice,
  running = false,
  switchModel,
}: {
  client: VerityClient;
  model: string | undefined;
  chosen: string | undefined;
  /** Changes when the accounts should be read again, such as the picker opening. */
  refresh: unknown;
  notice: RateLimitNotice | null;
  /** A turn is running that a switch would interrupt; the offer asks first, as the picker does. */
  running?: boolean;
  /** `account` null: the default; `from`: the account left, null the default. */
  switchModel: (model: string, account?: string | null, from?: string | null) => void;
}): SessionAccountChoice {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [usesInstanceLogins, setUsesInstanceLogins] = useState<boolean>();
  const [openCodeNamedAccounts, setOpenCodeNamedAccounts] = useState(false);
  const [limits, setLimits] = useState<ProviderLimitSummary[]>([]);
  const blocked = notice?.level === 'blocked';
  useEffect(() => {
    let current = true;
    void Promise.allSettled([
      Promise.resolve().then(() => client.listProviderConnections()),
      Promise.resolve().then(() => client.listProviderLimits()),
    ]).then(([listed, read]) => {
      if (!current) return;
      if (listed.status === 'fulfilled') {
        setConnections(listed.value.connections);
        setUsesInstanceLogins(listed.value.usesInstanceLogins);
        setOpenCodeNamedAccounts(listed.value.openCodeNamedAccounts === true);
      }
      if (read.status === 'fulfilled') setLimits(read.value);
    });
    return () => {
      current = false;
    };
  }, [client, refresh, blocked]);

  const engine = engineLabel(model);
  const own = useMemo(
    () =>
      connections.filter(
        (connection) =>
          engine !== 'OpenCode' &&
          connection.id !== undefined &&
          connection.provider === PROVIDER_BY_ENGINE[engine],
      ),
    [connections, engine],
  );
  // A choice made with another provider's model says nothing about this one: the
  // server runs the turn on the default, so the picker marks that one.
  const defaultId = own.find((connection) => connection.isDefault)?.id;
  const pinned = own.find((connection) => connection.id === chosen)?.id;
  const current = pinned ?? defaultId;
  const nowSeconds = Math.floor(Date.now() / 1000);

  // Picking the default clears the session's choice rather than pinning that
  // account by id: the session then follows a default changed later, too.
  // A default pinned by id is left as the default, so its limit is filed where
  // the way back (null) looks for it.
  const from = pinned === defaultId ? null : (pinned ?? null);
  const switchTo = useCallback(
    (next: string, account?: string) =>
      account === undefined
        ? switchModel(next)
        : switchModel(next, account === defaultId ? null : account, from),
    [switchModel, defaultId, from],
  );

  // A session pinned to the default by id (as older versions did on every pick)
  // changes when the default is picked: it then follows the default again.
  const changes = useCallback(
    (account: string | undefined) =>
      account !== undefined &&
      (account !== current || (account === defaultId && pinned !== undefined)),
    [current, defaultId, pinned],
  );
  const openCodeConnections = connections.filter(
    (connection) => connection.provider === 'opencode',
  );
  const openCode = openCodeConnections.find((connection) => connection.id !== undefined);
  const sources =
    openCodeNamedAccounts || openCode === undefined
      ? undefined
      : {
          OpenCode: `${accountDisplayName(openCode, 'OpenCode', false)} · ${
            openCode.managed ? 'Managed' : 'Personal'
          }`,
        };
  // The model id already names the OpenCode account. These groups may appear
  // while the running session is using any engine.
  const openCodeGroups = openCodeNamedAccounts
    ? openCodeConnectionLabels(openCodeConnections)
    : undefined;
  if (own.length < 2 || model === undefined)
    return {
      usesInstanceLogins,
      picker:
        sources === undefined && openCodeGroups === undefined
          ? undefined
          : { engine, items: [], sources, openCodeGroups },
      changes,
      limitAction: undefined,
      switchTo,
    };

  const picker: EngineAccounts = {
    engine,
    ...(sources === undefined ? {} : { sources }),
    ...(openCodeGroups === undefined ? {} : { openCodeGroups }),
    items: own.map((connection) => ({
      id: connection.id!,
      label: accountName(connection, engine),
      selected: connection.id === current,
      limitReached: atLimit(limits, connection.id!, nowSeconds),
    })),
  };
  // Only for the provider whose limit the banner names, and only an account
  // no reading shows at its limit.
  const spare =
    blocked && notice.providerLabel === engine
      ? own.find(
          (connection) => connection.id !== current && !atLimit(limits, connection.id!, nowSeconds),
        )
      : undefined;
  return {
    usesInstanceLogins,
    picker,
    changes,
    switchTo,
    limitAction:
      spare === undefined
        ? undefined
        : {
            label: `Use ${accountDisplayName(spare, engine, true)}`,
            onPress: () => {
              if (!running) return switchTo(model, spare.id!);
              Alert.alert(
                'Interrupt the running turn?',
                'Switching the account stops the agent that is working right now. Its progress so far stays in the transcript.',
                [
                  { text: 'Keep working', style: 'cancel' },
                  {
                    text: 'Switch anyway',
                    style: 'destructive',
                    onPress: () => switchTo(model, spare.id!),
                  },
                ],
              );
            },
          },
  };
}

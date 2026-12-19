import type { VerityClient } from '@verity/mobile';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
  SettingsListPanel,
  SettingsMessage,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import type { IconName } from '../../components/Icon';
import {
  Button,
  Card,
  CardHero,
  Group,
  Row,
  Sheet,
  StatusDot,
  StatusTag,
  Text,
} from '../../components/ui';
import { createVerityClient } from '../../lib/client';
import {
  lastConnectionCheck,
  runConnectionCheck,
  subscribeConnectionCheck,
  type ConnectionCheck,
  type HopId,
  type HopState,
} from '../../lib/connectionCheck';
import { ROLE_WAIT_MS, useIsAdministratorWithin } from '../../lib/useIsAdministratorWithin';
import { cancelWatching, startWatching, useWatching } from '../../lib/watching';

/**
 * Settings › Diagnostics (docs/adr/0039-diagnostics-for-people-with-a-problem.md):
 * whether Verity is reachable, and one way to report a problem. Statuses of
 * updates, accounts, Premium, logs and server resources stay on the screens
 * that manage them. Nothing here runs in the background: the check runs when
 * the page opens or on request, and recording only while Verity is watching.
 */
export default function DiagnosticsScreen() {
  const client = useMemo(() => createVerityClient(), []);
  return client ? (
    <Diagnostics client={client} />
  ) : (
    <SettingsMessage title="Not connected" subtitle="Connect to your Verity server first." />
  );
}

const time = (value: number | string) =>
  new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const deviceName =
  Platform.OS === 'ios' ? (Platform.isPad ? 'This iPad' : 'This iPhone') : 'This device';

const HOP_TITLES: Record<HopId, string> = {
  phone: deviceName,
  relay: 'Internet relay',
  server: 'Your server',
};

const HOP_STATUS: Record<HopState, { intent: 'ready' | 'needsSetup' | 'unknown'; label: string }> =
  {
    ok: { intent: 'ready', label: 'OK' },
    failed: { intent: 'needsSetup', label: 'No answer' },
    unknown: { intent: 'unknown', label: 'Not checked' },
  };

function headline(check: ConnectionCheck): { icon: IconName; title: string; detail: string } {
  if (check.ok) {
    return { icon: 'wifi', title: 'Verity is reachable', detail: `Checked at ${time(check.at)}` };
  }
  if (check.hops.some((hop) => hop.id === 'relay' && hop.state === 'failed')) {
    return {
      icon: 'wifi-off',
      title: "Can't reach the internet relay",
      detail: `Check that ${deviceName.replace('This', 'this')} is online.`,
    };
  }
  const viaRelay = check.hops.some((hop) => hop.id === 'relay');
  return {
    icon: 'wifi-off',
    title: "Can't reach your server",
    detail: viaRelay
      ? 'Make sure it is switched on and online.'
      : 'Make sure it is switched on and that you are on its network or VPN.',
  };
}

function ConnectionCard({
  check,
  checking,
  onCheck,
}: {
  check: ConnectionCheck | null;
  checking: boolean;
  onCheck: () => void;
}) {
  const shown =
    check === null || checking
      ? { icon: 'wifi' as const, title: 'Checking…', detail: 'Asking your server' }
      : headline(check);
  const ok = !checking && check?.ok === true;
  return (
    <Card stacked divided>
      <CardHero
        icon={shown.icon}
        tone={ok ? 'ready' : 'neutral'}
        title={shown.title}
        detail={shown.detail}
        {...(checking ? { status: <StatusTag intent="transient" label="Checking" /> } : {})}
      />
      {!checking && check !== null && !check.ok && check.hops.length > 0 ? (
        <Group>
          {check.hops.map((hop) => (
            <Row
              key={hop.id}
              title={HOP_TITLES[hop.id]}
              trailing={
                <StatusDot
                  intent={HOP_STATUS[hop.state].intent}
                  label={HOP_STATUS[hop.state].label}
                />
              }
            />
          ))}
        </Group>
      ) : null}
      <Button
        label="Check again"
        icon="refresh-cw"
        variant={check !== null && !check.ok && !checking ? 'primary' : 'secondary'}
        disabled={checking}
        onPress={onCheck}
        fullWidth
      />
    </Card>
  );
}

function WatchingCard({
  until,
  onReport,
  onCancel,
}: {
  until: number;
  onReport: () => void;
  onCancel: () => void;
}) {
  return (
    <Card stacked divided>
      <CardHero
        icon="eye"
        tone="neutral"
        title="Verity is watching"
        detail={`Keep working until the problem shows up. Stops by itself at ${time(until)}.`}
      />
      <View style={styles.actions}>
        <Button label="It happened – create report" onPress={onReport} fullWidth />
        <Button label="Cancel" variant="text" onPress={onCancel} fullWidth />
      </View>
    </Card>
  );
}

export function Diagnostics({ client }: { client: VerityClient }) {
  // Starting before the role is known would skip the server's own window for
  // an administrator without saying so.
  const administrator = useIsAdministratorWithin(ROLE_WAIT_MS);
  const check = useSyncExternalStore(
    subscribeConnectionCheck,
    lastConnectionCheck,
    lastConnectionCheck,
  );
  const watching = useWatching();
  const [checking, setChecking] = useState(false);
  const [asking, setAsking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const runCheck = useCallback(() => {
    setChecking(true);
    void runConnectionCheck(client)
      .catch(() => undefined)
      .finally(() => setChecking(false));
  }, [client]);
  // Once per visit: opening the page is the request to check.
  useFocusEffect(runCheck);

  const report = () => {
    setAsking(false);
    router.push('/settings/support-report');
  };
  const watch = () => {
    if (starting || administrator === undefined) return;
    setStarting(true);
    setError(undefined);
    void startWatching(client, { administrator })
      .catch(() => setError('Could not start watching. Try again.'))
      .finally(() => {
        setStarting(false);
        setAsking(false);
      });
  };

  return (
    <SettingsScaffold title="Diagnostics" detail state={{ error, saving: false }}>
      {watching !== null ? (
        <WatchingCard
          until={watching.until}
          onReport={report}
          onCancel={() =>
            void cancelWatching().catch(() => setError('Could not stop watching. Try again.'))
          }
        />
      ) : null}
      <ConnectionCard check={check} checking={checking} onCheck={runCheck} />
      {watching === null ? (
        <SettingsListPanel>
          <SettingsNavRow
            icon="message-square"
            title="Something isn't working"
            onPress={() => setAsking(true)}
          />
        </SettingsListPanel>
      ) : null}
      <Sheet visible={asking} title="Something isn't working" onClose={() => setAsking(false)}>
        <View style={styles.sheet}>
          <Text variant="subtitle">Is it happening right now?</Text>
          <Group>
            <Row
              leading={{ icon: 'zap' }}
              title="Yes"
              subtitle="Create a report now"
              onPress={report}
              navigates
            />
            <Row
              leading={{ icon: 'eye' }}
              title="No, only now and then"
              subtitle="Verity watches for up to an hour while you keep working"
              onPress={watch}
              disabled={starting || administrator === undefined}
              navigates
            />
          </Group>
          <Text variant="footnote" tone="muted">
            No messages, files or passwords.
          </Text>
        </View>
      </Sheet>
    </SettingsScaffold>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { gap: theme.spacing.xs },
  sheet: { gap: theme.spacing.md, paddingBottom: theme.spacing.md },
}));

import type { AuditEvent, VerityClient } from '@verity/mobile';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  SettingsGroup,
  SettingsListPanel,
  SettingsMessage,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { NetworkEventRow } from '../../components/logs/NetworkEventRow';
import { Row, Text, ToggleRow } from '../../components/ui';
import { createVerityClient } from '../../lib/client';
import { firewallProblem, networkProtectionStatus } from '../../lib/networkProtection';
import {
  retryFailedVeritySettings,
  saveVeritySettings,
  useLoadVeritySettings,
  useVeritySettings,
} from '../../lib/settingsStore';

/** How many log entries the page itself shows. */
const RECENT_EVENTS = 5;

export default function NetworkProtectionScreen() {
  const client = useMemo(() => createVerityClient(), []);
  if (!client)
    return (
      <SettingsMessage
        title="Not connected"
        subtitle="Connect to your Verity server to manage network protection."
        screenTitle="Network protection"
      />
    );
  return <NetworkProtectionView client={client} />;
}

function NetworkProtectionView({ client }: { client: VerityClient }) {
  const reload = useLoadVeritySettings(client);
  const { settings, loading, saving } = useVeritySettings();
  const enabled = settings?.projectEgressEnabled === true;
  const supported =
    settings?.projectEgressEnabled !== undefined && settings?.projectEgressAvailable !== undefined;
  const problem = firewallProblem(settings);
  const unavailable = problem !== undefined;
  // The problem clears only once the server has reached the firewall again.
  useEffect(() => {
    if (!unavailable) return;
    const timer = setInterval(reload, 10_000);
    return () => clearInterval(timer);
  }, [reload, unavailable]);
  return (
    <SettingsScaffold
      title="Network protection"
      detail
      onRetry={() => {
        void retryFailedVeritySettings(client).then((retried) => {
          if (!retried) reload();
        });
      }}
    >
      <SettingsGroup title="Experimental">
        <SettingsListPanel>
          <ToggleRow
            title="Network protection"
            subtitle={
              supported ? 'Projects only reach hosts you allow' : networkProtectionStatus(settings)
            }
            leading={{ icon: 'shield' }}
            value={enabled}
            disabled={loading || saving > 0 || !supported || (!enabled && unavailable)}
            onValueChange={(value) => {
              void saveVeritySettings(client, { projectEgressEnabled: value });
            }}
          />
          {problem ? (
            <Row
              title={problem.title}
              subtitle={problem.detail}
              leading={{ dot: 'needsSetup' }}
              wrap
            />
          ) : null}
        </SettingsListPanel>
        {supported && !enabled ? (
          <Text variant="bodySmall" tone="muted">
            Applies the next time a sandbox starts. Some package installs may fail, and previews are
            unavailable while it is on.
          </Text>
        ) : null}
      </SettingsGroup>
      <RecentNetworkLogs client={client} />
    </SettingsScaffold>
  );
}

/** The latest decisions, as far as this person may read them; the full log is one tap away. */
function RecentNetworkLogs({ client }: { client: VerityClient }) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void Promise.resolve()
        .then(() => client.auditEvents({ domain: 'network' }))
        .then((list) => {
          if (active) setEvents(list?.events.slice(0, RECENT_EVENTS) ?? []);
        })
        // The full log says why it cannot be read.
        .catch(() => undefined);
      return () => {
        active = false;
      };
    }, [client]),
  );
  return (
    <SettingsGroup title="Network logs">
      <SettingsListPanel>
        {events.map((event) => (
          <NetworkEventRow key={event.eventId} event={event} compact />
        ))}
        <Row
          title="View all"
          accessibilityLabel="Network logs, view all"
          navigates
          onPress={() =>
            router.push({ pathname: '/settings/audit-logs', params: { category: 'network' } })
          }
        />
      </SettingsListPanel>
    </SettingsGroup>
  );
}

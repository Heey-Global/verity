import type { AuditEvent, VerityClient } from '@verity/mobile';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { firewallLeading } from '../../components/network/firewallLeading';
import { ProjectNetworkActivity } from '../../components/settings/ProjectNetworkActivity';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, Row, StatusDot, Text } from '../../components/ui';

export const ignore = () => undefined;
export const projectId = 'shop-app';

/** A NAS in the operator's tailnet: the sandbox sees addresses, not device names. */
export const NAS = '100.101.20.7';
const DATABASE = '192.168.1.40';

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

const event = (n: number, kind: string, host: string, port: number, ago: number): AuditEvent => ({
  eventId: `event-${String(n)}`,
  operationId: `operation-${String(n)}`,
  kind,
  domain: 'network',
  recordedAt: minutesAgo(ago),
  project: { id: projectId, label: 'Shop App' },
  imageId: null,
  payload: {
    host,
    port,
    protocol: 'tcp',
    ...(kind === 'network.allowed' ? { expiresAt: null, duration: 'always' } : {}),
  },
  initiator: { kind: 'user', isRequester: true },
});

const client = {
  projectNetworkActivity: () =>
    Promise.resolve({
      events: [
        event(1, 'network.allowed', NAS, 445, 12),
        event(2, 'network.allowed', DATABASE, 5432, 60),
      ],
      nextBefore: null,
      oldestRecordedAt: null,
    }),
} as unknown as VerityClient;

function LocalRule({ host, port }: { host: string; port: string }) {
  return (
    <SettingsGroup
      title={host}
      trailing={
        <Button
          label="Block"
          accessibilityLabel={`Block ${host}`}
          variant="destructive"
          size="compact"
          onPress={ignore}
        />
      }
    >
      <SettingsListPanel>
        <Row
          title={port}
          subtitle="Local network · Always allowed"
          leading={firewallLeading('allowed')}
          trailing={
            <Button
              label="Remove"
              accessibilityLabel={`Revoke ${host} · ${port}`}
              variant="secondary"
              size="compact"
              onPress={ignore}
            />
          }
        />
      </SettingsListPanel>
    </SettingsGroup>
  );
}

/** The project's Network page with network protection off, so the internet is open. */
export function NetworkPage({
  enforced = true,
  overlay,
}: {
  enforced?: boolean;
  overlay?: ReactNode;
}) {
  return (
    <View style={{ flex: 1 }}>
      <SettingsScaffold title="Network" detail>
        <SettingsGroup title="Protection">
          <SettingsListPanel>
            <Row
              title="Local network"
              subtitle={
                enforced
                  ? 'Your network, VPN and this server’s host'
                  : 'The block could not be set up on this server'
              }
              leading={{ icon: 'server' }}
              trailing={
                <StatusDot
                  intent={enforced ? 'ready' : 'needsSetup'}
                  label={enforced ? 'Needs approval' : 'Open'}
                />
              }
              wrap
            />
            <Row
              title="Internet"
              leading={{ icon: 'globe' }}
              trailing={<StatusDot intent="optional" label="Open" />}
            />
          </SettingsListPanel>
          <Text variant="subtitle" tone={enforced ? 'muted' : 'attention'}>
            {enforced
              ? 'Sessions in this project reach only the local devices and ports allowed here.'
              : 'Sessions can reach every device on your local network. The rules below have no effect until the block is set up.'}
          </Text>
        </SettingsGroup>
        <LocalRule host={NAS} port="Port 445 (SMB) · TCP" />
        <LocalRule host={DATABASE} port="Port 5432 (PostgreSQL) · TCP" />
        <Button label="Allow a local device" icon="plus" variant="secondary" onPress={ignore} />
        <ProjectNetworkActivity
          client={client}
          projectId={projectId}
          revision={1}
          canReadGlobalLogs={false}
        />
      </SettingsScaffold>
      {overlay}
    </View>
  );
}

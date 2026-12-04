import {
  codeHostFromConnection,
  forgejoConnection,
  githubRepositoryAccessReady,
  type ForgeConnectionList,
  type VerityClient,
} from '@verity/mobile';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Text } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { CodeHostIcon } from '../../../components/CodeHostIcon';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsMessage,
  SettingsPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../../components/settings/SettingsChrome';
import { type ComponentProps } from 'react';
import { type StatusIntent } from '../../../components/ui/Status';
import { settingsStyles as styles } from '../../../components/settings/settingsStyles';
import { createVerityClient } from '../../../lib/client';
import { githubActionNeeded, useGithubPermission } from '../../../lib/githubPermission';
import { useLoadVeritySettings, useVeritySettings } from '../../../lib/settingsStore';
import { AdministratorOnly } from '../../../components/settings/AdministratorOnly';

type Usage = Awaited<ReturnType<VerityClient['getConnectionUsage']>>;

type Connection = {
  /** Absent for connectors that report their own status instead of a project count. */
  usageKey?: Exclude<keyof Usage, 'forgejo'>;
  title: string;
  group: string;
  icon: ComponentProps<typeof SettingsNavRow>['icon'];
  subtitle: string;
  route: Href;
  connected: boolean;
  status?: string;
  statusIntent?: StatusIntent;
};

function ConnectionsScreenContent() {
  const client = useMemo(() => createVerityClient(), []);
  return client ? (
    <ConnectionsView client={client} />
  ) : (
    <SettingsMessage
      title="Not connected"
      subtitle="Connect to your Verity server first."
      screenTitle="Connectors"
    />
  );
}

function usedIn(count: number): string {
  return `Used in ${count} ${count === 1 ? 'project' : 'projects'}`;
}

/**
 * GitHub and Forgejo as rows of the same kind, so neither reads as the primary
 * code host. All four setups render: GitHub only, Forgejo only, both, or neither
 * (both rows then offer "Connect").
 */
function CodeHostRows({
  githubConnected,
  githubStatus,
  forge,
  usage,
}: {
  githubConnected: boolean;
  githubStatus: { intent: StatusIntent; label: string } | undefined;
  forge: ForgeConnectionList | null;
  usage: Usage | null;
}) {
  const { theme } = useUnistyles();
  const mark = (provider: 'github' | 'forgejo') => ({
    element: <CodeHostIcon provider={provider} color={theme.colors.action} />,
  });
  const forgejo = forgejoConnection(forge);
  const forgejoHost = forgejo ? codeHostFromConnection(forgejo) : undefined;
  const githubSubtitle = 'Repository access, commit author, signing key';
  return (
    <SettingsListPanel>
      <SettingsNavRow
        icon={mark('github')}
        title="GitHub"
        subtitle={
          usage && githubConnected ? `${githubSubtitle} · ${usedIn(usage.github)}` : githubSubtitle
        }
        status={
          githubStatus ?? {
            intent: githubConnected ? 'ready' : 'optional',
            label: githubConnected ? 'Connected' : 'Connect',
          }
        }
        onPress={() => router.push('/settings/github')}
      />
      {forgejo && forgejoHost ? (
        <SettingsNavRow
          icon={mark('forgejo')}
          title={forgejoHost.title}
          subtitle={
            usage
              ? `${forgejoHost.host} · ${usedIn(usage.forgejo[forgejo.id] ?? 0)}`
              : forgejoHost.host
          }
          status={{ intent: 'ready', label: 'Connected' }}
          onPress={() =>
            router.push({ pathname: '/settings/forgejo/[id]', params: { id: forgejo.id } })
          }
        />
      ) : forge !== null ? (
        // Without /connections (older server, non-admin) Forgejo cannot be added.
        <SettingsNavRow
          icon={mark('forgejo')}
          title="Forgejo"
          subtitle="Self-hosted Git server"
          status={{ intent: 'optional', label: 'Connect' }}
          onPress={() => router.push('/settings/forgejo/new')}
        />
      ) : null}
    </SettingsListPanel>
  );
}

function ConnectionsView({ client }: { client: VerityClient }) {
  const reload = useLoadVeritySettings(client);
  const { settings } = useVeritySettings();
  const githubConnected = githubRepositoryAccessReady(settings);
  const githubPermission = useGithubPermission(client, githubConnected);
  const [matrix, setMatrix] = useState<{ connected: boolean; status?: string }>({
    connected: false,
  });
  const [attendeeConnected, setAttendeeConnected] = useState(false);
  const [mcpCount, setMcpCount] = useState(0);
  const [dopplerCount, setDopplerCount] = useState(0);
  const [shareCount, setShareCount] = useState(0);
  const [managedCount, setManagedCount] = useState(0);
  const [forge, setForge] = useState<ForgeConnectionList | null>(null);
  const [usage, setUsage] = useState<Awaited<
    ReturnType<VerityClient['getConnectionUsage']>
  > | null>(null);
  const [google, setGoogle] = useState<{ connected: boolean; accountEmail: string | null } | null>(
    null,
  );
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void Promise.allSettled([
        client.listIntegrations(),
        client.listHttpMcpConnections(),
        Promise.resolve().then(() => client.getGoogleConnection()),
        Promise.resolve().then(() => client.getConnectionUsage()),
        Promise.resolve().then(() => client.listConnections()),
        Promise.resolve().then(() => client.getAttendeeSettings()),
        Promise.resolve().then(() => client.doppler.listConnections()),
        Promise.resolve().then(() => client.networkShares.listConnections()),
        Promise.resolve().then(() => client.providerAccounts.listManaged()),
      ]).then(
        ([
          integrations,
          mcp,
          googleAccount,
          connectionUsage,
          forgeConnections,
          attendee,
          doppler,
          shares,
          managed,
        ]) => {
          if (!active) return;
          if (managed.status === 'fulfilled') setManagedCount(managed.value.accounts.length);
          if (shares.status === 'fulfilled') setShareCount(shares.value.length);
          if (doppler.status === 'fulfilled') setDopplerCount(doppler.value.length);
          if (forgeConnections.status === 'fulfilled') setForge(forgeConnections.value);
          setError(
            integrations.status === 'rejected' ||
              mcp.status === 'rejected' ||
              googleAccount.status === 'rejected' ||
              attendee.status === 'rejected',
          );
          if (attendee.status === 'fulfilled') setAttendeeConnected(attendee.value.configured);
          if (connectionUsage.status === 'fulfilled') setUsage(connectionUsage.value);
          if (googleAccount.status === 'fulfilled')
            setGoogle({
              connected: googleAccount.value.connected,
              accountEmail: googleAccount.value.accountEmail,
            });
          if (integrations.status === 'fulfilled') {
            const account = integrations.value.accounts.find((item) => item.provider === 'matrix');
            setMatrix(account ? { connected: true, status: account.status } : { connected: false });
          }
          if (mcp.status === 'fulfilled') setMcpCount(mcp.value.length);
        },
      );
      return () => {
        active = false;
      };
    }, [client, retry]),
  );
  const rows: Connection[] = [
    {
      title: 'Managed AI accounts',
      group: 'AI',
      icon: 'users',
      subtitle: 'Accounts you sign in and hand to team members',
      route: '/settings/services/managed-ai-accounts' as Href,
      connected: managedCount > 0,
      ...(managedCount > 0
        ? { status: managedCount === 1 ? '1 account' : `${managedCount} accounts` }
        : {}),
    },
    {
      title: 'Google',
      usageKey: 'google',
      group: 'Files & documents',
      icon: 'folder',
      subtitle: 'Drive, Docs, Sheets, Slides, mail and calendar',
      route: '/settings/google' as Href,
      connected: google?.connected ?? settings?.googleDriveConnected === true,
      ...(google?.accountEmail ? { status: google.accountEmail } : {}),
    },
    {
      title: 'Network shares',
      group: 'Files & documents',
      icon: 'hard-drive',
      subtitle: 'Folders on a NAS or file server (SMB)',
      route: '/settings/services/network-shares' as Href,
      connected: shareCount > 0,
      ...(shareCount > 0 ? { status: shareCount === 1 ? '1 share' : `${shareCount} shares` } : {}),
    },
    {
      title: 'Matrix',
      usageKey: 'matrix',
      group: 'Communication',
      icon: 'message-circle',
      subtitle: 'Import room messages into project knowledge',
      route: '/settings/services/matrix',
      connected: matrix.connected,
      ...(matrix.status && matrix.status !== 'online' ? { status: matrix.status } : {}),
    },
    {
      title: 'Doppler',
      usageKey: 'doppler',
      group: 'Secrets',
      icon: 'cloud',
      subtitle: 'Managed secrets for your projects',
      route: '/settings/services/doppler' as Href,
      connected: dopplerCount > 0,
      ...(dopplerCount > 0
        ? { status: dopplerCount === 1 ? '1 connection' : `${dopplerCount} connections` }
        : {}),
    },
    {
      title: 'MCP servers',
      usageKey: 'mcp',
      group: 'Advanced',
      icon: 'link',
      subtitle: 'Connect additional agent tools',
      route: '/settings/services/mcp',
      connected: mcpCount > 0,
      ...(mcpCount > 0 ? { status: `${mcpCount} configured` } : {}),
    },
  ];
  const renderRows = (items: Connection[], includeMeetings = false) => (
    <SettingsListPanel>
      {items.map((item) => (
        <SettingsNavRow
          key={item.title}
          icon={item.icon}
          title={item.title}
          subtitle={
            usage && item.connected && item.usageKey
              ? `${item.subtitle} · Used in ${usage[item.usageKey]} ${usage[item.usageKey] === 1 ? 'project' : 'projects'}`
              : item.subtitle
          }
          status={{
            intent:
              item.statusIntent ??
              (item.connected
                ? item.status && item.status !== 'online' && item.title === 'Matrix'
                  ? 'transient'
                  : 'ready'
                : 'optional'),
            label: item.status ?? (item.connected ? 'Connected' : 'Connect'),
          }}
          onPress={() => router.push(item.route)}
        />
      ))}
      {includeMeetings ? (
        <SettingsNavRow
          icon="mic"
          title="Attendee"
          status={{
            intent: attendeeConnected ? 'ready' : 'optional',
            label: attendeeConnected ? 'Connected' : 'Connect',
          }}
          subtitle="Online meeting bots and transcripts"
          onPress={() => router.push('/settings/services/attendee')}
        />
      ) : null}
    </SettingsListPanel>
  );
  return (
    <SettingsScaffold
      title="Connectors"
      detail
      onRetry={() => {
        reload();
        setRetry((value) => value + 1);
      }}
    >
      {['Code', 'AI', 'Files & documents', 'Communication', 'Secrets', 'Advanced'].map((group) => (
        <SettingsGroup key={group} title={group}>
          {group === 'Code' ? (
            <CodeHostRows
              githubConnected={githubConnected}
              githubStatus={
                githubConnected && githubActionNeeded(githubPermission)
                  ? { intent: 'needsSetup', label: 'Action needed' }
                  : undefined
              }
              forge={forge}
              usage={usage}
            />
          ) : (
            renderRows(
              rows.filter((item) => item.group === group),
              group === 'Communication',
            )
          )}
        </SettingsGroup>
      ))}
      {error ? (
        <SettingsPanel>
          <Text style={styles.reproHint}>
            Some connection statuses could not be loaded. Open a connection to check its status.
          </Text>
        </SettingsPanel>
      ) : null}
    </SettingsScaffold>
  );
}

export default function ConnectionsScreen() {
  return (
    <AdministratorOnly service="Connectors" screenTitle="Connectors">
      <ConnectionsScreenContent />
    </AdministratorOnly>
  );
}

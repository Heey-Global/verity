import { networkProtectionStatus } from '../../lib/networkProtection';
import { resetFeatureHints } from '../../lib/featureHints';
import { useTaskPreferences } from '../../lib/taskPreferences';
import { setNewDesignEnabled, useNewDesign, useNewDesignChoice } from '../../lib/homePreferences';
// Settings, top level: what is left to set up, where everything lives, and the
// two app-wide switches. Everything with a form of its own is one tap deeper.
//
// The rule this screen keeps is that it fits on a phone without scrolling past
// the fold to find the thing that needs attention: the checklist names what is
// unfinished, and each row below it is a destination, not a control.
import {
  githubRepositoryAccessReady,
  VerityApiError,
  type SecretStatus,
  type VeritySettings,
  settingsChecklist,
  settingsChecklistHeadline,
  type AuditHealth,
  type BackupStatus,
  type SettingsChecklistItemId,
  type VerityClient,
} from '@verity/mobile';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Platform, Pressable, Text, View } from 'react-native';

import {
  SettingsBanner,
  SettingsGroup,
  SettingsListPanel,
  SettingsLoading,
  SettingsMessage,
  SettingsNavRow,
  SettingsScaffold,
  SettingsToggleRow,
} from '../../components/settings/SettingsChrome';
import { settingsStyles as styles } from '../../components/settings/settingsStyles';
import { backupRowSummary } from '../../components/settings/backup/backupText';
import { useAppUpdateFacts } from '../../lib/appUpdateFacts';
import { appUpdateSummary } from '../../lib/appUpdateSummary';
import { githubActionNeeded, useGithubPermission } from '../../lib/githubPermission';
import { createVerityClient, getVerityBaseUrl } from '../../lib/client';
import { logoutBrowser } from '../../lib/browserSession';
import { getOtherServerProfiles } from '../../lib/serverProfile';
import { serverConnection } from '../../lib/serverConnection';
import { useIsAdministrator } from '../../lib/useIsAdministrator';
import { useServerUpdateBadge } from '../../lib/serverUpdateBadge';
import { enterDemoMode, isDemoMode } from '../../lib/demoMode';
import {
  retryFailedVeritySettings,
  saveVeritySettings,
  loadVeritySettings,
  useVeritySettings,
  veritySettingsLoadFailed,
} from '../../lib/settingsStore';
import {
  recallSettingsIndex,
  rememberSettingsIndex,
  SETTINGS_WAIT_MS,
  settingsIndexIdentity,
} from '../../lib/settingsIndexCache';
import { FIREWALL_ICON } from '../../components/network/firewallLeading';

// Where each unfinished setup step is actually fixed. Exhaustive over the id
// union by type, so a checklist item added in `@verity/mobile` cannot ship
// without a destination — a row that explains a problem but goes nowhere is
// worse than no row.
const CHECKLIST_ROUTES: Readonly<Record<SettingsChecklistItemId, Href>> = {
  secretStore: '/settings/secret-store' as Href,
  githubAccess: '/settings/github' as Href,
  commitAuthor: '/settings/github' as Href,
  verifiedCommits: '/settings/github' as Href,
};

/** Whether the server has said if a row applies. `failed` says nothing about the
 *  row, so it is asked again on the next visit instead of being remembered. */
type RowAnswer = 'pending' | 'answered' | 'failed';
const answerOf = (error: unknown): RowAnswer =>
  error instanceof VerityApiError && (error.status === 403 || error.status === 404)
    ? 'answered'
    : 'failed';

export default function SettingsIndexScreen() {
  const baseUrl = getVerityBaseUrl();
  const client = useMemo(() => createVerityClient(), [baseUrl]);

  if (!client) {
    return (
      <SettingsMessage
        title="Not connected"
        subtitle="Configure your Verity server address in setup to edit Verity settings."
      />
    );
  }
  return <SettingsIndexView key={baseUrl} baseUrl={baseUrl} client={client} />;
}

function SettingsIndexView({ client, baseUrl }: { client: VerityClient; baseUrl: string | null }) {
  const taskPreferences = useTaskPreferences();
  const newDesign = useNewDesign();
  const designChoice = useNewDesignChoice();
  const { savedAt } = useVeritySettings();
  const [recalled] = useState(() => recallSettingsIndex(baseUrl));
  const [identity] = useState(settingsIndexIdentity);
  const [settings, setSettings] = useState<VeritySettings | null>(recalled?.settings ?? null);
  const [secretStatus, setSecretStatus] = useState<SecretStatus | undefined>(
    recalled?.secretStatus,
  );
  const [access, setAccess] = useState<'allowed' | 'denied' | undefined>(recalled?.access);
  const [accessError, setAccessError] = useState<string>();
  const [secretStatusFailed, setSecretStatusFailed] = useState(false);
  // Home already asked who this is, so the rows need not wait for the settings;
  // the settings response confirms or corrects it.
  const role = useIsAdministrator();
  const administrator = access === undefined ? role === true : access === 'allowed';
  const [retryAccess, setRetryAccess] = useState(0);
  const saveRevision = useRef(0);
  useFocusEffect(
    useCallback(() => {
      let active = true;
      let request = 0;
      const check = () => {
        const attempt = ++request;
        const revision = saveRevision.current;
        const current = () => active && request === attempt && getVerityBaseUrl() === baseUrl;
        void client.getVeritySettings().then(
          (next) => {
            if (!current()) return;
            if (revision === saveRevision.current) setSettings(next);
            setAccess('allowed');
            setAccessError(undefined);
            void client.getSecretStatus().then(
              (status) => {
                if (!current()) return;
                setSecretStatus(status);
                setSecretStatusFailed(false);
              },
              () => {
                if (current()) setSecretStatusFailed(true);
              },
            );
          },
          (error: unknown) => {
            if (!current()) return;
            if (error instanceof VerityApiError && error.status === 403) {
              setAccess('denied');
              setSettings(null);
              setSecretStatus(undefined);
              setSecretStatusFailed(false);
              setAccessError(undefined);
            } else {
              setAccessError(error instanceof Error ? error.message : 'Could not load settings');
            }
          },
        );
      };
      check();
      const stop = serverConnection.onRecovered(check);
      return () => {
        active = false;
        stop();
      };
      // A sibling save updates the server settings while this screen remains mounted.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [baseUrl, client, retryAccess, savedAt]),
  );
  const githubConnected = administrator && githubRepositoryAccessReady(settings);
  // Surfaced on the Connections row so a grant still owed in GitHub is visible
  // without first opening the connection that needs it.
  const githubPermission = useGithubPermission(client, githubConnected);
  const githubActionPending = githubConnected && githubActionNeeded(githubPermission);
  const [pendingAdvancedMode, setPendingAdvancedMode] = useState<boolean | undefined>(undefined);
  const saveAdvancedMode = async (value: boolean) => {
    if (!administrator || pendingAdvancedMode !== undefined || getVerityBaseUrl() !== baseUrl)
      return;
    setPendingAdvancedMode(value);
    try {
      const outcome = await saveVeritySettings(client, { advancedModeEnabled: value });
      if (outcome !== 'saved' || getVerityBaseUrl() !== baseUrl) return;
      saveRevision.current++;
      setSettings((previous) =>
        previous ? { ...previous, advancedModeEnabled: value } : previous,
      );
    } finally {
      setPendingAdvancedMode(undefined);
    }
  };
  const updateVersion = useServerUpdateBadge(administrator);
  const { facts: appUpdate } = useAppUpdateFacts();
  // Members never see a Server version, so this summary is app-only for them.
  const updateSummary = appUpdateSummary(appUpdate, updateVersion);
  const [connectedCount, setConnectedCount] = useState<number | undefined>(
    recalled?.connectedCount,
  );
  // `null` while unknown or on a Server without a Secret Safe device registry. The row
  // holds its place while unknown and goes once the Server says it does not apply.
  const [approvalDeviceCount, setApprovalDeviceCount] = useState<number | null>(
    recalled?.approvalDeviceCount ?? null,
  );
  const [approvalsAnswer, setApprovalsAnswer] = useState<RowAnswer>(
    recalled?.answered.approvals || isDemoMode() ? 'answered' : 'pending',
  );
  const [auditAnswer, setAuditAnswer] = useState<RowAnswer>(
    recalled?.answered.audit ? 'answered' : 'pending',
  );
  const [backupAnswer, setBackupAnswer] = useState<RowAnswer>(
    recalled?.answered.backup ? 'answered' : 'pending',
  );
  const approvalsKnown = approvalsAnswer !== 'pending';
  const auditKnown = auditAnswer !== 'pending';
  const backupKnown = backupAnswer !== 'pending';
  useFocusEffect(
    useCallback(() => {
      if (isDemoMode()) return;
      let active = true;
      // Inside the promise, so a failure of any kind only leaves the row away. The screen
      // reaches the Safe through a project, so without one the row would lead nowhere.
      Promise.resolve()
        .then(async () => {
          if ((await client.listProjects()).length === 0) return null;
          const { devices, personId } = await client.safeSecrets.approvalDevices.list();
          return devices.filter((d) => d.personId === personId).length;
        })
        .then((count) => {
          if (!active) return;
          setApprovalDeviceCount(count);
          setApprovalsAnswer('answered');
        })
        .catch((error: unknown) => {
          if (!active) return;
          setApprovalDeviceCount(null);
          setApprovalsAnswer(answerOf(error));
        });
      return () => {
        active = false;
      };
    }, [client]),
  );
  const keyConfigured = settings?.uplinkSubscriptionKeyConfigured === true;
  const [uplinkState, setUplinkState] = useState<'active' | 'rejected' | 'pending'>(
    recalled?.uplinkState ?? 'pending',
  );
  // `null` until the Server says this device may read audit logs. Administrators see
  // the row meanwhile; members never do, nor Servers that answered without a trail.
  const [auditHealth, setAuditHealth] = useState<AuditHealth | null>(recalled?.auditHealth ?? null);
  // An unavailable capability still has a useful explanation. A denied request
  // (members get 403) must not expose administrator controls.
  const [backup, setBackup] = useState<BackupStatus | null>(recalled?.backup ?? null);
  // Re-read on focus: this screen stays mounted under /devices, where the
  // count changes.
  useFocusEffect(
    useCallback(() => {
      if (!administrator) return;
      let active = true;
      // Only the row's subtitle depends on it, so a failure leaves the row bare
      // rather than raising a banner over the whole screen.
      client
        .listPairedDevices()
        .then((devices) => active && setConnectedCount(devices.length))
        .catch(() => undefined);
      client
        .auditHealth()
        .then((health) => {
          if (!active) return;
          setAuditHealth(health);
          setAuditAnswer('answered');
        })
        .catch((error: unknown) => active && setAuditAnswer(answerOf(error)));
      client
        .getBackupStatus()
        .then((status) => {
          if (!active) return;
          setBackup(status);
          setBackupAnswer('answered');
        })
        .catch((error: unknown) => {
          if (!active) return;
          setBackup(null);
          setBackupAnswer(answerOf(error));
        });
      return () => {
        active = false;
      };
    }, [administrator, client]),
  );
  // On its own: the key is only known once the settings answer, and that must not
  // send the requests above a second time.
  useFocusEffect(
    useCallback(() => {
      if (!administrator || !keyConfigured) return;
      let active = true;
      // A stored key is not an active subscription: Uplink may have refused it.
      // Keep the last known state while re-reading so the row does not flicker.
      client
        .getUplinkDiagnostics()
        .then(
          (status) =>
            active &&
            setUplinkState(
              status.control === 'connected' ||
                (status.control === 'idle' && status.entitlement === 'checked')
                ? 'active'
                : status.control === 'rejected'
                  ? 'rejected'
                  : 'pending',
            ),
        )
        .catch(() => active && setUplinkState('pending'));
      return () => {
        active = false;
      };
    }, [administrator, client, keyConfigured]),
  );

  // Every answer is in, so this state is worth remembering for the next visit.
  const complete =
    approvalsKnown &&
    (access === 'denied' ||
      (administrator &&
        auditKnown &&
        backupKnown &&
        (secretStatus !== undefined || secretStatusFailed)));
  // Only while the role itself is unknown, which takes a cold deep link: showing
  // the rows everyone has would tell an administrator that the others are missing.
  const loading = access === undefined && role === undefined && accessError === undefined;
  const [waitedLong, setWaitedLong] = useState(false);
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setWaitedLong(true), SETTINGS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [loading]);
  useEffect(() => {
    if (!complete || access === undefined) return;
    rememberSettingsIndex(baseUrl, identity, {
      access,
      settings,
      secretStatus,
      auditHealth,
      backup,
      approvalDeviceCount,
      connectedCount,
      uplinkState,
      answered: {
        approvals: approvalsAnswer === 'answered',
        audit: auditAnswer === 'answered',
        backup: backupAnswer === 'answered',
      },
    });
  }, [
    complete,
    baseUrl,
    identity,
    access,
    settings,
    secretStatus,
    auditHealth,
    backup,
    approvalDeviceCount,
    connectedCount,
    uplinkState,
    approvalsAnswer,
    auditAnswer,
    backupAnswer,
  ]);

  const checklist = settingsChecklist({
    settings,
    secretStatus,
    failed: accessError !== undefined || secretStatusFailed,
  });

  const statusError =
    accessError ?? (secretStatusFailed ? 'Could not check secret store status.' : undefined);
  const retryStatus = () => setRetryAccess((current) => current + 1);

  if (loading && !waitedLong) {
    return (
      <SettingsScaffold title="Settings" state={{ error: undefined, saving: false }}>
        <SettingsLoading />
      </SettingsScaffold>
    );
  }

  return (
    <SettingsScaffold
      title="Settings"
      {...(!administrator ? { state: { error: statusError, saving: false } } : {})}
      onRetry={() => {
        if (getVerityBaseUrl() !== baseUrl) return;
        if (administrator) {
          void retryFailedVeritySettings(client).then((retried) => {
            if (retried) return;
            if (veritySettingsLoadFailed()) void loadVeritySettings(client);
            retryStatus();
          });
        } else {
          retryStatus();
        }
      }}
    >
      {loading ? <SettingsLoading /> : null}
      {administrator && statusError !== undefined ? (
        <SettingsBanner message={statusError} onRetry={retryStatus} />
      ) : null}
      {administrator && checklist.kind === 'ready' && checklist.remaining > 0 ? (
        <View style={styles.checklistPanel}>
          <Text style={styles.checklistHeadline} accessibilityRole="header">
            {settingsChecklistHeadline(checklist)}
          </Text>
          <Text style={styles.checklistSubtitle}>
            Verity can run agents already. These steps unlock the rest.
          </Text>
          {checklist.items.map((item) => (
            <Pressable
              key={item.id}
              style={({ pressed }) => [styles.checklistRow, pressed ? styles.pressed : null]}
              onPress={() => router.push(CHECKLIST_ROUTES[item.id])}
              accessibilityRole="button"
              accessibilityLabel={`${item.title}. ${item.done ? 'Done' : item.detail}`}
            >
              <Text style={styles.checklistMark}>{item.done ? '✓' : '○'}</Text>
              <View style={styles.checklistRowBody}>
                <Text
                  style={[
                    styles.checklistRowTitle,
                    item.done ? styles.checklistRowTitleDone : null,
                  ]}
                >
                  {item.title}
                </Text>
                {!item.done ? <Text style={styles.checklistSubtitle}>{item.detail}</Text> : null}
              </View>
            </Pressable>
          ))}
        </View>
      ) : null}

      <SettingsGroup title="Personal context">
        <SettingsListPanel>
          <SettingsNavRow
            icon="file-text"
            title="Instructions"
            subtitle="Your rules across projects"
            onPress={() =>
              router.push({ pathname: '/settings/context', params: { kind: 'instructions' } })
            }
          />
          <SettingsNavRow
            icon="book-open"
            title="Memory"
            subtitle="Review and edit learned facts"
            onPress={() =>
              router.push({ pathname: '/settings/context', params: { kind: 'memory' } })
            }
          />
          <SettingsNavRow
            icon="cpu"
            title="AI Account"
            subtitle="Claude, Codex and OpenCode for your turns"
            onPress={() => router.push('/settings/ai-accounts')}
          />
        </SettingsListPanel>
      </SettingsGroup>
      {/* The new design opens Shared knowledge from the end of Home; until the
          stored choice is known the group stays away rather than show and vanish. */}
      {!administrator || designChoice !== false ? null : (
        <SettingsGroup title="Knowledge">
          <SettingsListPanel>
            <SettingsNavRow
              icon="book-open"
              title="Shared knowledge"
              subtitle="Reference material available to agents across projects"
              onPress={() => router.push('/settings/shared-knowledge')}
            />
          </SettingsListPanel>
        </SettingsGroup>
      )}
      <SettingsGroup title="Features">
        <SettingsListPanel>
          {administrator ? (
            <SettingsNavRow
              icon="user"
              title="Assistant"
              subtitle="Voice notes, mail and calendar, project tasks"
              onPress={() => router.push('/settings/assistant')}
            />
          ) : null}
          {administrator ? (
            <SettingsNavRow
              icon="activity"
              title="QA"
              subtitle="Watches and repairs CI in every coding project"
              onPress={() => router.push('/settings/repairs')}
            />
          ) : null}
          {administrator ? (
            <SettingsNavRow
              icon="link"
              title="Connectors"
              subtitle="AI, code, documents and other services"
              status={
                githubActionPending ? { intent: 'needsSetup', label: 'Action needed' } : undefined
              }
              onPress={() => router.push('/settings/services')}
            />
          ) : null}
          <SettingsNavRow
            icon="check-square"
            title="Tasks"
            subtitle="Verity button, Apple Watch"
            status={
              taskPreferences.enabled
                ? { intent: 'ready', label: 'On' }
                : { intent: 'optional', label: 'Off' }
            }
            onPress={() => router.push('/settings/tasks')}
          />
          {administrator ? (
            <SettingsNavRow
              icon="mic"
              title="Meeting transcription"
              onPress={() => router.push('/settings/transcription')}
            />
          ) : null}
          {administrator ? (
            <SettingsNavRow
              icon="shield"
              title="Vulnerability scan"
              subtitle="Known vulnerabilities in code projects"
              onPress={() => router.push('/settings/vulnerability-scan')}
            />
          ) : null}
          {administrator ? (
            <SettingsNavRow
              icon="zap"
              signature
              title="Verity Premium"
              subtitle="Online sharing, remote access"
              status={
                settings === null
                  ? undefined
                  : !settings.uplinkSubscriptionKeyConfigured
                    ? { intent: 'optional', label: 'Not active' }
                    : uplinkState === 'rejected'
                      ? { intent: 'needsSetup', label: 'Key rejected' }
                      : uplinkState === 'active'
                        ? { intent: 'ready', label: 'Active' }
                        : { intent: 'optional', label: 'Configured' }
              }
              onPress={() => router.push('/settings/premium')}
            />
          ) : null}
          {administrator ? (
            <SettingsToggleRow
              label="Verity Control"
              subtitle="Advanced mode for server administration sessions"
              value={pendingAdvancedMode ?? settings?.advancedModeEnabled ?? false}
              disabled={settings === null || pendingAdvancedMode !== undefined}
              onValueChange={(value) => void saveAdvancedMode(value)}
            />
          ) : null}
        </SettingsListPanel>
      </SettingsGroup>

      <SettingsGroup title="App & Server">
        <SettingsListPanel>
          <SettingsNavRow
            icon="download"
            title={administrator ? 'Updates' : 'App updates'}
            subtitle={administrator || updateSummary.status ? updateSummary.subtitle : undefined}
            status={updateSummary.status}
            onPress={() =>
              router.push(
                administrator ? '/settings/server-update' : '/settings/server-update?appOnly=1',
              )
            }
          />
          {administrator ? (
            <SettingsNavRow
              icon={FIREWALL_ICON}
              title="Network protection"
              subtitle={networkProtectionStatus(settings)}
              onPress={() => router.push('/settings/network-protection' as Href)}
            />
          ) : null}
          {administrator && (backup !== null || !backupKnown) ? (
            <SettingsNavRow
              icon="hard-drive"
              title="Backup"
              {...(backup !== null ? backupRowSummary(backup) : {})}
              onPress={() => router.push('/settings/backup' as Href)}
            />
          ) : null}
          {administrator ? (
            <SettingsNavRow
              icon="trash-2"
              title="Leftover session files"
              onPress={() => router.push('/settings/checkout-cleanup' as Href)}
            />
          ) : null}
          {/* These three hold their place until the server says they do not apply. */}
          {approvalDeviceCount !== null || !approvalsKnown ? (
            <SettingsNavRow
              icon="lock"
              title="Secret approvals"
              subtitle={
                approvalDeviceCount === null
                  ? undefined
                  : approvalDeviceCount === 1
                    ? '1 device'
                    : approvalDeviceCount === 0
                      ? 'No device yet'
                      : `${String(approvalDeviceCount)} devices`
              }
              onPress={() => router.push('/settings/secret-approvals' as Href)}
            />
          ) : null}
          <SettingsNavRow
            icon="server"
            title="Server address"
            subtitle={isDemoMode() ? 'Local demo' : (getVerityBaseUrl() ?? 'Not set')}
            onPress={() => {
              if (isDemoMode()) {
                Alert.alert('Demo mode', 'Exit the demo to connect to your own Verity server.');
              } else {
                router.push('/onboarding/server-url?reconfigure=1');
              }
            }}
            accessibilityLabel="Change server address"
          />
          {!isDemoMode() ? (
            <SettingsNavRow
              icon="layers"
              title="Servers"
              subtitle={
                getOtherServerProfiles().length === 0
                  ? 'This server only'
                  : `${String(getOtherServerProfiles().length + 1)} servers`
              }
              onPress={() => router.push('/settings/servers' as Href)}
            />
          ) : null}
          {administrator ? (
            <SettingsNavRow
              icon="monitor"
              title="Devices & Web Browsers"
              subtitle={connectedCount !== undefined ? `${connectedCount} connected` : undefined}
              onPress={() => router.push('/devices')}
              accessibilityLabel="Manage devices and web browsers"
            />
          ) : null}
          {administrator && (auditHealth !== null || !auditKnown) ? (
            <SettingsNavRow
              icon="file-text"
              title="Logs"
              subtitle="Audit history and system output"
              status={
                auditHealth?.status === 'degraded'
                  ? { intent: 'needsSetup', label: 'Needs review' }
                  : undefined
              }
              onPress={() => router.push('/settings/audit-logs' as Href)}
            />
          ) : null}
        </SettingsListPanel>
      </SettingsGroup>

      <SettingsGroup title="This app">
        <SettingsListPanel>
          {!administrator && Platform.OS === 'web' && !isDemoMode() ? (
            <SettingsNavRow
              icon="arrow-right"
              title="Sign out"
              onPress={() => {
                void logoutBrowser()
                  .then(() => router.replace('/web-connect'))
                  .catch(() => Alert.alert('Could not sign out', 'Try again.'));
              }}
            />
          ) : null}
          <SettingsToggleRow
            label="New design (preview)"
            subtitle="Home with everything that needs you, a compact project list and a page per project"
            value={newDesign}
            onValueChange={setNewDesignEnabled}
          />
          {!isDemoMode() ? (
            <SettingsNavRow
              icon="help-circle"
              title="Show welcome tour again"
              subtitle="Replays the welcome session and hints"
              onPress={() => {
                void resetFeatureHints()
                  .then(() =>
                    router.push({ pathname: '/onboarding/starter', params: { replay: '1' } }),
                  )
                  .catch((error: unknown) =>
                    Alert.alert(
                      'Could not reset hints',
                      error instanceof Error ? error.message : 'Please try again.',
                    ),
                  );
              }}
            />
          ) : null}
          {/* Everyone may have a problem to report; server parts stay with administrators. */}
          <SettingsNavRow
            icon="activity"
            title="Diagnostics"
            onPress={() => router.push('/settings/diagnostics')}
          />
          {!isDemoMode() ? (
            <SettingsNavRow
              icon="play"
              title="Try demo"
              subtitle="Sample data and simulated AI"
              onPress={() => {
                void enterDemoMode()
                  .then(() => router.replace('/'))
                  .catch((error: unknown) =>
                    Alert.alert(
                      'Could not start demo',
                      error instanceof Error ? error.message : 'Please try again.',
                    ),
                  );
              }}
            />
          ) : null}
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

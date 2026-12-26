// Backup: set up encrypted backups of this server and see whether they work.
// Setup is three steps on this one route — explain, show the recovery key once,
// success — and afterwards the route is the status page. Restoring a lost
// server stays with the installer (docs/INSTALLER_RECOVERY.md).
import {
  VerityApiError,
  type BackupKeyOffer,
  type BackupStatus,
  type VerityClient,
} from '@verity/mobile';
import { getRandomBytes } from 'expo-crypto';
import { router, type Href } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { formatBytes } from '../../lib/auditLabels';
import { ManualBackupCard } from '../../components/settings/backup/ManualBackupCard';
import { diagnosticText } from '../../components/settings/backup/diagnosticText';
import { Confetti } from '../../components/premium/Confetti';
import { RecoveryKeyStep, removeKeyFile } from '../../components/settings/backup/RecoveryKeyStep';
import {
  KEY_OUTCOME_UNKNOWN,
  backupAlertText,
  backupStatusRows,
  formatBackupTime,
  formatInterval,
  DEFAULT_INTERVAL_MS,
  secretsKeyReplacedNotice,
} from '../../components/settings/backup/backupText';
import { useBackupStatus } from '../../components/settings/backup/useBackupStatus';
import {
  SettingsGroup,
  SettingsMessage,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import {
  Button,
  Card,
  CardHead,
  Group,
  HintBox,
  Row,
  SectionHeader,
  StatusDot,
  StatusTag,
  StepIntro,
  SuccessHero,
  Text,
} from '../../components/ui';
import { createVerityClient } from '../../lib/client';

type Available = Extract<BackupStatus, { available: true }>;
type Step = { kind: 'status' } | { kind: 'key'; offer: BackupKeyOffer } | { kind: 'success' };

export default function BackupScreen() {
  const client = useMemo(() => createVerityClient(), []);
  if (!client)
    return (
      <SettingsMessage
        title="Not connected"
        subtitle="Configure your Verity server address in setup to manage backups."
        screenTitle="Backup"
      />
    );
  return <BackupView client={client} />;
}

function BackupView({ client }: { client: VerityClient }) {
  const [step, setStep] = useState<Step>({ kind: 'status' });
  const [watching, setWatching] = useState(false);
  // The success step watches the first capture start and finish.
  const { state, reload } = useBackupStatus(client, {
    poll: watching,
    watchManual: step.kind === 'status',
  });
  const firstDone =
    state.kind === 'ready' && state.status.available && state.status.lastSuccess != null;
  useEffect(() => {
    setWatching(step.kind === 'success' && !firstDone);
  }, [step.kind, firstDone]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  // An offered key that was never confirmed is discarded on the server when the
  // operator leaves, so the next attempt starts over with a new key.
  const pending = useRef<BackupKeyOffer | null>(null);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    removeKeyFile();
    return () => {
      left.current = true;
      if (pending.current !== null) void client.cancelBackupSetup().catch(() => undefined);
    };
  }, [client]);

  const begin = (): void => {
    setBusy(true);
    setError(undefined);
    void client
      .beginBackupSetup(getRandomBytes)
      .then((offer) => {
        // The operator left while the key was being generated.
        if (left.current) {
          void client.cancelBackupSetup().catch(() => undefined);
          return;
        }
        pending.current = offer;
        setStep({ kind: 'key', offer });
      })
      .catch(() => setError('Could not start the setup. Try again.'))
      .finally(() => setBusy(false));
  };
  const confirm = (offer: BackupKeyOffer): void => {
    setBusy(true);
    setError(undefined);
    // Leaving during confirmation must not cancel a key the server may already use.
    pending.current = null;
    void client
      .confirmBackupSetup(offer)
      .then(() => {
        setStep({ kind: 'success' });
        void reload();
      })
      .catch(async (failure: unknown) => {
        const after = await client.getBackupStatus().catch(() => undefined);
        if (after?.available === true && after.configured) {
          // A lost reply, a retry of a committed offer and another device's setup
          // look the same from here, so claim neither success nor an unused key.
          setStep({ kind: 'status' });
          void reload();
          setError(KEY_OUTCOME_UNKNOWN);
          return;
        }
        if (failure instanceof VerityApiError && failure.status === 410) {
          // Backups are off, so this key was never used.
          setStep({ kind: 'status' });
          setError('The key expired before it was confirmed. Set up again to get a new key.');
          return;
        }
        if (left.current) {
          void client.cancelBackupSetup().catch(() => undefined);
          return;
        }
        pending.current = offer;
        setError('Could not turn on backup. Try again.');
      })
      .finally(() => setBusy(false));
  };

  const banner = {
    error: error ?? (state.kind === 'error' ? state.message : undefined),
    saving: false,
  };
  const retry = (): void => {
    setError(undefined);
    void reload();
  };

  if (step.kind === 'key')
    return (
      <SettingsScaffold
        title="Backup"
        detail
        state={banner}
        footer={
          <Button
            label="I saved it, turn on backup"
            loading={busy}
            fullWidth
            onPress={() => confirm(step.offer)}
          />
        }
      >
        <RecoveryKeyStep recoveryKey={step.offer.recoveryKey} />
      </SettingsScaffold>
    );

  if (step.kind === 'success')
    return (
      <SettingsScaffold
        title="Backup"
        detail
        state={banner}
        footer={<Button label="Done" fullWidth onPress={() => setStep({ kind: 'status' })} />}
      >
        <SetupSuccess status={state.kind === 'ready' ? state.status : undefined} />
      </SettingsScaffold>
    );

  if (state.kind !== 'ready')
    return (
      <SettingsScaffold title="Backup" detail state={banner} onRetry={retry}>
        {state.kind === 'loading' ? <Loading /> : null}
      </SettingsScaffold>
    );

  const status = state.status;
  if (!status.available)
    return (
      <SettingsScaffold title="Backup" detail state={banner} onRetry={retry}>
        <Unavailable reason={status.reason} />
      </SettingsScaffold>
    );

  if (!status.configured)
    return (
      <SettingsScaffold
        title="Backup"
        detail
        state={banner}
        onRetry={retry}
        footer={
          <Button
            label="Set up backup"
            icon="hard-drive"
            loading={busy}
            fullWidth
            onPress={begin}
          />
        }
      >
        <SetupIntro />
      </SettingsScaffold>
    );

  return (
    <SettingsScaffold title="Backup" detail state={banner} onRetry={retry}>
      {state.kind === 'ready' && state.stale && status.manual ? (
        <HintBox
          title="Status unavailable"
          message="Showing the last known status. The current backup result is unknown. We’ll keep checking."
        />
      ) : null}
      {status.manual ? (
        <ManualBackupCard status={status} manual={status.manual} client={client} reload={reload} />
      ) : null}
      <BackupStatusView status={status} />
    </SettingsScaffold>
  );
}

function Loading() {
  const { theme } = useUnistyles();
  return <ActivityIndicator color={theme.colors.text} />;
}

function Unavailable({ reason }: { reason: string }) {
  return (
    <Card stacked>
      <CardHead
        title={reason === 'installer-required' ? 'Server preparation needed' : 'Backup unavailable'}
        subtitle={
          reason === 'installer-required'
            ? 'Update the server to prepare backups automatically. If preparation failed, check the server update details.'
            : 'Backup is not working on this server right now. Check the server logs.'
        }
      />
      {reason === 'installer-required' && (
        <Button label="Server updates" onPress={() => router.push('/settings/server-update')} />
      )}
    </Card>
  );
}

function SetupIntro() {
  return (
    <>
      <StepIntro
        headline="Your server,"
        accent="backed up."
        lead="Settings, projects, sessions and knowledge, saved automatically."
      />
      <View style={styles.stack}>
        <SectionHeader title="How it works" />
        <Card flush>
          <Row
            leading={{ icon: 'clock' }}
            title="Every 6 hours"
            subtitle="You can change this later"
          />
        </Card>
        <Card flush>
          <Row
            leading={{ icon: 'lock', signature: true }}
            title="Encrypted"
            subtitle="Only your recovery key opens it"
          />
        </Card>
        <Card flush>
          <Row
            leading={{ icon: 'hard-drive' }}
            title="Stored on this server"
            subtitle="Copy the backup folder elsewhere to survive a broken disk"
          />
        </Card>
      </View>
    </>
  );
}

function SetupSuccess({ status }: { status: BackupStatus | undefined }) {
  const { theme } = useUnistyles();
  const interval =
    status?.available === true ? (status.intervalMs ?? DEFAULT_INTERVAL_MS) : DEFAULT_INTERVAL_MS;
  const done = status?.available === true && status.lastSuccess != null;
  return (
    <>
      <Confetti />
      <SuccessHero
        title="Backup activated"
        lead={`Your server is now backed up ${formatInterval(interval, 'long')}.`}
      />
      <Card flush>
        <Row
          title={done ? 'First backup finished' : 'First backup running'}
          subtitle={
            done
              ? 'From now on, only changes are saved.'
              : 'Takes a while the first time, then only changes. You can keep working.'
          }
          trailing={
            done ? (
              <StatusDot intent="ready" label="Done" />
            ) : (
              <ActivityIndicator color={theme.colors.textMuted} />
            )
          }
        />
      </Card>
    </>
  );
}

function CompactDetails({
  data,
  running,
}: {
  data: NonNullable<Available['compact']>;
  running: boolean;
}) {
  const size = (value: string) =>
    Number(value) < 1000 ? value + ' B' : formatBytes(Number(value));
  const reasons = {
    'invalid-git': 'Invalid Git data',
    unstable: 'Changed during backup',
    unreadable: 'Access denied',
  };
  return (
    <SettingsGroup title={running ? 'Backup progress' : 'Latest compact attempt'}>
      <Group>
        <Row
          title="Backup scope"
          subtitle="Database, server identity, Git, workspaces, sessions, knowledge and retained archives"
        />
        <Row
          title="Processed for direct storage"
          subtitle={String(data.direct) + ' files · ' + size(data.directBytes)}
        />
        <Row
          title="Git references for reconstruction"
          subtitle={String(data.rebuilt) + ' files · ' + size(data.rebuiltBytes)}
        />
        <Row
          title="Excluded entries"
          subtitle={String(data.excluded) + ' · Reinstall dependencies after restore.'}
        />
        {data.large > 0 ? (
          <Row
            title="Large workspace and session files"
            subtitle={
              String(data.large) +
              ' processed for direct storage (100 MiB or more). Includes ignored files.'
            }
          />
        ) : null}
        {data.estimate !== null ? (
          <Row
            title="Estimated destination space"
            subtitle={size(data.estimate) + ' before reserve'}
          />
        ) : null}
        {data.addedBytes !== null ? (
          <Row title="Added to repository" subtitle={size(data.addedBytes) + ' before cleanup'} />
        ) : null}
        {data.affected > 0 ? (
          <Row
            title={'Incomplete projects · ' + String(data.affected)}
            subtitle={[
              data.reasons.map((reason) => reasons[reason]).join(', '),
              ...data.projectRefs,
              ...(data.affected > data.projectRefs.length ? ['…'] : []),
            ].join(' · ')}
          />
        ) : null}
      </Group>
    </SettingsGroup>
  );
}

function BackupStatusView({ status }: { status: Available }) {
  const rows = backupStatusRows(status);
  const replaced = secretsKeyReplacedNotice(status);
  // The manual action card already shows the attempt and any space warning.
  const alerts =
    status.manual && !status.capturing
      ? status.alerts.filter((code) => {
          if (
            code === 'insufficient-space' &&
            (status.manual?.blocked || status.manual?.insufficient)
          )
            return false;
          return (
            !status.attempt?.failure ||
            !(
              code === 'consecutive-failures' ||
              (code === 'stale-backup' && status.lastSuccess == null)
            )
          );
        })
      : status.alerts;
  return (
    <>
      {alerts.length > 0 || (!status.manual && status.attempt?.failure) ? (
        <ProblemCard status={status.manual ? { ...status, alerts, attempt: undefined } : status} />
      ) : !status.manual &&
        status.attempt &&
        status.lastSuccess != null &&
        !status.lastProbe &&
        !status.capturing ? (
        <Card stacked>
          <CardHead
            title="Backup complete"
            subtitle="Your backup is ready."
            trailing={<StatusTag intent="ready" label="Saved" />}
          />
          <Text variant="bodySmall" tone="muted">
            Run a restore test to check that your backup and recovery key work together.
          </Text>
        </Card>
      ) : null}
      {replaced ? <HintBox title={replaced.title} message={replaced.message} /> : null}
      {status.compact ? (
        <CompactDetails data={status.compact} running={!!status.capturing} />
      ) : null}
      <SettingsGroup title="Status">
        <Group>
          {status.attempt && !status.manual ? (
            <Row
              title="Last attempt started"
              subtitle={formatBackupTime(status.attempt.startedAt)}
              trailing={
                <StatusDot
                  intent={status.attempt.failure ? 'needsSetup' : 'ready'}
                  label={status.attempt.failure ? 'Failed' : 'Succeeded'}
                />
              }
            />
          ) : null}
          {rows.map((row) => (
            <Row
              key={row.title}
              title={
                row.title === 'Last backup' && status.compact
                  ? 'Last full backup'
                  : row.title === 'Last backup' && (status.attempt || status.manual)
                    ? 'Last successful backup'
                    : row.title
              }
              trailing={
                row.title === 'Next backup' || (status.manual && row.title === 'Last backup') ? (
                  <Text variant="body" tone="muted">
                    {row.value}
                  </Text>
                ) : (
                  <StatusDot intent={row.intent} label={row.value} />
                )
              }
            />
          ))}
        </Group>
      </SettingsGroup>
      <SettingsGroup title="Actions">
        <Group>
          {status.lastSuccess != null ? (
            <Row
              leading={{ icon: 'check-square' }}
              title="Test restore"
              subtitle="Checks that your backup and key work"
              navigates
              onPress={() => router.push('/settings/backup-test' as Href)}
            />
          ) : null}
          <Row
            leading={{ icon: 'sliders' }}
            title="Options"
            subtitle="Schedule, pause, recovery key"
            navigates
            onPress={() => router.push('/settings/backup-options' as Href)}
          />
        </Group>
      </SettingsGroup>
    </>
  );
}

function ProblemCard({ status }: { status: Available }) {
  const failure = status.attempt?.failure;
  const repeated = status.alerts.includes('consecutive-failures');
  const details = failure ? diagnosticText(failure) : undefined;
  return (
    <Card stacked attention>
      <CardHead
        title={failure ? (repeated ? 'Backups keep failing' : 'Last backup failed') : 'Backup'}
        subtitle={
          status.lastSuccess != null
            ? `Last backup ${formatBackupTime(status.lastSuccess, Date.now(), { inline: true })}`
            : 'No successful backup yet'
        }
        trailing={<StatusTag intent="needsSetup" label={failure ? 'Failed' : 'Needs attention'} />}
      />
      {details ? <HintBox title={details.title} message={details.message} /> : null}
      {status.alerts.map((code) => {
        if (
          details &&
          (code === 'consecutive-failures' ||
            (code === 'stale-backup' && status.lastSuccess == null))
        )
          return null;
        const text = backupAlertText(code);
        return <HintBox key={code} title={text.title} message={text.message} />;
      })}
      {status.alerts.includes('probe-overdue') ? (
        <Button
          label="Test restore"
          size="compact"
          onPress={() => router.push('/settings/backup-test' as Href)}
        />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: theme.spacing.sm },
}));

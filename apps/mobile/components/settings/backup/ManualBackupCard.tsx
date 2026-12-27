import { VerityApiError, type BackupStatus, type VerityClient } from '@verity/mobile';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { formatBytes } from '../../../lib/auditLabels';
import { Button, Card, CardHead, HintBox, StatusTag, Text } from '../../ui';
import { formatBackupTime, outdatedEstimate } from './backupText';
import { GitChecks } from './GitChecks';
import { diagnosticText } from './diagnosticText';

type Available = Extract<BackupStatus, { available: true }>;
type Manual = NonNullable<Available['manual']>;

function inline(at: number) {
  return formatBackupTime(at, Date.now(), { inline: true });
}

function size(bytes: string) {
  return Number(bytes) < 1000 ? bytes + ' B' : formatBytes(Number(bytes));
}

function startError(error: unknown) {
  if (error instanceof VerityApiError) {
    switch (error.status) {
      case 409:
        return 'Another backup operation was in progress. Try again once it finishes.';
      case 507:
        return 'Free space at the backup destination before trying again.';
      case 403:
        return 'Only administrators can manage backups.';
      case 400:
        return 'Check the backup setup before trying again.';
    }
  }
  return 'Could not confirm the start. Check the latest attempt before trying again.';
}

export function ManualBackupCard({
  status,
  projectName,
  manual,
  client,
  reload,
}: {
  status: Available;
  projectName: (ref: string) => string;
  manual: Manual;
  client: VerityClient;
  reload: () => Promise<void>;
}) {
  const { theme } = useUnistyles();
  const sending = useRef(false);
  // A poll may have finished while the start request was in flight.
  const latest = useRef(status);
  useLayoutEffect(() => {
    latest.current = status;
  }, [status]);
  const [busy, setBusy] = useState(false);
  const [previousAttempt, setPreviousAttempt] = useState<number>();
  const [accepted, setAccepted] = useState<{
    startedAt: number;
    previous: Available;
  }>();
  const [error, setError] = useState<{
    message: string;
    previous: number | undefined;
    contention: boolean;
    space: boolean;
    priorStatus: Available;
  }>();
  useEffect(() => {
    if (!error?.contention) return;
    const timer = setTimeout(
      () => setError((current) => (current === error ? undefined : current)),
      15000,
    );
    return () => clearTimeout(timer);
  }, [error]);
  const attempt = status.attempt;
  useEffect(() => {
    if (accepted && !status.capturing && attempt?.startedAt === accepted.startedAt)
      setAccepted(undefined);
  }, [accepted, attempt, status.capturing]);
  // A transient read failure after a successful POST must not re-enable the button.
  // The next fresh status wins even if the optional attempt record was lost.
  const started =
    manual.startedAt ?? (accepted?.previous === status ? accepted.startedAt : undefined);
  const awaitingSpace =
    error?.space &&
    error.previous === attempt?.startedAt &&
    (error.priorStatus === status || manual.availableBytes == null);
  // Once a fresh measurement replaces the rejection, a later unavailable
  // measurement must not revive it.
  useEffect(() => {
    if (error?.space && !awaitingSpace) setError(undefined);
  }, [error, awaitingSpace]);
  const blocked = manual.blocked || !!awaitingSpace;
  const start = async () => {
    if (sending.current || blocked) return;
    sending.current = true;
    setBusy(true);
    setPreviousAttempt(attempt?.startedAt);
    setAccepted(undefined);
    setError(undefined);
    try {
      setAccepted({
        startedAt: (await client.startBackupNow()).startedAt,
        previous: latest.current,
      });
    } catch (reason) {
      setError({
        message: startError(reason),
        previous: attempt?.startedAt,
        contention: reason instanceof VerityApiError && reason.status === 409,
        space: reason instanceof VerityApiError && reason.status === 507,
        priorStatus: latest.current,
      });
    } finally {
      await reload();
      sending.current = false;
      setBusy(false);
    }
  };

  if (status.capturing || started != null)
    return (
      <Card stacked>
        <CardHead
          title="Backing up…"
          trailing={<ActivityIndicator color={theme.colors.textMuted} />}
        />
        <Text variant="bodySmall" tone="muted">
          {started != null ? 'Started ' + inline(started) + '. ' : ''}You can leave this page.
        </Text>
      </Card>
    );

  const failure = attempt?.failure
    ? diagnosticText(
        attempt.gitChecks?.some((check) => check.reason !== 'ok')
          ? { reason: attempt.failure.reason, stage: attempt.failure.stage }
          : attempt.failure,
      )
    : undefined;
  const requestError =
    error && (!error.space || awaitingSpace) && error.previous === attempt?.startedAt
      ? error.message
      : undefined;
  const done =
    !busy &&
    !requestError &&
    status.lastSuccess != null &&
    attempt?.failure === null &&
    (accepted ? attempt.startedAt === accepted.startedAt : attempt.startedAt !== previousAttempt);
  const unknown =
    !busy && accepted != null && !done && (!attempt || attempt.startedAt !== accepted.startedAt);
  const partial = attempt?.failure?.reason === 'incomplete';
  const outdated = outdatedEstimate(status);
  const low = manual.blocked || manual.nearlyFull || (manual.insufficient && !outdated);
  const heading = failure
    ? status.alerts.includes('consecutive-failures')
      ? 'Backups keep failing'
      : 'Backup failed'
    : low
      ? manual.blocked
        ? 'Not enough space'
        : 'Backup may not fit'
      : done
        ? 'Backup complete'
        : status.paused
          ? 'Schedule paused'
          : 'Back up now';
  return (
    <Card stacked attention={!!failure || low || unknown}>
      <CardHead
        title={
          partial && !status.alerts.includes('consecutive-failures') ? 'Backup incomplete' : heading
        }
        trailing={
          partial ? (
            <StatusTag intent="needsSetup" label="Partial" />
          ) : done && !low ? (
            <StatusTag intent="ready" label="Saved" />
          ) : undefined
        }
      />
      {unknown ? (
        <HintBox
          title="Outcome unknown"
          message="The server accepted your request, but the latest status doesn’t confirm its result. Check the last successful backup before trying again."
        />
      ) : null}
      {failure && attempt ? (
        <>
          <Text variant="bodySmall" tone="muted">
            Last attempt started {inline(attempt.startedAt)}.
          </Text>
          <HintBox title={failure.title} message={failure.message}>
            {attempt.gitChecks?.length ? (
              <GitChecks attempt={attempt} projectName={projectName} />
            ) : null}
          </HintBox>
        </>
      ) : done && status.lastSuccess != null ? (
        <Text variant="bodySmall" tone="muted">
          Finished {inline(status.lastSuccess)}.
          {!status.lastProbe ? ' Check your recovery key with a restore test.' : ''}
        </Text>
      ) : null}
      {attempt && !failure && attempt.gitChecks?.length ? (
        <GitChecks attempt={attempt} projectName={projectName} />
      ) : null}
      {status.paused ? (
        <Text variant="bodySmall" tone="muted">
          A one-time backup keeps the schedule paused.
        </Text>
      ) : null}
      {low ? (
        <Text variant="bodySmall" tone="muted">
          {manual.blocked
            ? 'Free space at the backup destination before trying again.'
            : manual.nearlyFull
              ? 'Less than 10% of the backup disk is free.'
              : 'Free space at the destination to leave room for the backup.'}
        </Text>
      ) : null}
      <Text variant="bodySmall" tone="muted">
        {manual.estimate
          ? (outdated ? 'Outdated estimate · ' : 'Estimated ') +
            inline(manual.estimate.at) +
            ' · ' +
            size(manual.estimate.bytes)
          : 'No size estimate yet'}
        {'\n'}
        {!awaitingSpace && manual.availableBytes != null
          ? size(manual.availableBytes) + ' free at the destination'
          : 'Free space unknown'}
      </Text>
      {manual.sameDisk !== false ? (
        <Text variant="bodySmall" tone="muted">
          {manual.sameDisk
            ? 'This backup shares the server disk. If it fails, you’ll lose both copies.'
            : 'If the backup shares the server disk, keep a copy on a separate disk in case it fails.'}
        </Text>
      ) : null}
      {requestError ? <HintBox title="Backup request" message={requestError} /> : null}
      <Button
        fullWidth
        label={failure ? 'Try again' : 'Back up now'}
        disabled={blocked}
        loading={busy}
        onPress={() => void start()}
      />
    </Card>
  );
}

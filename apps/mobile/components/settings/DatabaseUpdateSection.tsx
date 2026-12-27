/**
 * The Database group of the Updates screen (ADR 0008 D14). Patch releases of the running
 * major arrive with Server updates, so the only action here is the guided major upgrade
 * the installed release offers. A server without an Updater shows no group at all.
 */
import {
  VerityApiError,
  describeDatabaseCard,
  isEndedOperation,
  isUnsettledUpgrade,
  type ServerDatabase,
  type VerityClient,
} from '@verity/mobile';
import { diagnosticText } from './backup/diagnosticText';
import { formatBackupTime } from './backup/backupText';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import {
  PostgresUpgradeOverlay,
  openPostgresUpgradeGuide,
  type TrackedUpgrade,
} from './PostgresUpgradeOverlay';
import { SettingsGroup } from './SettingsChrome';
import { settingsStyles } from './settingsStyles';
import { Button, Card, CardHead, ConfirmSheet, HintBox, StatusTag, Text } from '../ui';

const TAGS = {
  'up-to-date': { intent: 'ready', label: 'Up to date' },
  pending: { intent: 'needsSetup', label: 'Update' },
  unsupported: { intent: 'needsSetup', label: 'Unsupported' },
  unknown: { intent: 'unknown', label: 'Unknown' },
} as const;

/** Why a started upgrade never reached the Updater; nothing was changed in each case. */
const PREPARATION_FAILURES = {
  'backup-failed':
    'The backup failed, so nothing was changed. Start the upgrade again to retry the backup.',
  'backup-interrupted':
    'Verity restarted during the backup, so nothing was changed. Start the upgrade again.',
  'upgrade-refused': 'The upgrade is no longer offered. Nothing was changed.',
  'updater-busy':
    'Another update was running, so nothing was changed. Start the upgrade again once it is done.',
  'updater-unavailable':
    'The update service could not be reached. Nothing was changed. Start the upgrade again.',
} as const;

/** Outlives the screen: leaving Settings and coming back must not reopen it either. */
const dismissedBackups: { current: string | null } = { current: null };

const OFFLINE =
  'Verity will be offline while it copies and checks your data. This takes a few minutes or longer for large databases.';

/** A refusal is an answer the user can act on; anything else is a failed start. */
function startFailure(cause: unknown): string {
  if (cause instanceof VerityApiError && cause.message === 'backup-unavailable')
    return 'Backups were turned off or paused in the meantime, so nothing was changed. Start the upgrade again to continue without a backup.';
  return cause instanceof VerityApiError && cause.status === 409
    ? 'Another update is running, or this upgrade is no longer offered. Try again later.'
    : 'Could not start the upgrade.';
}

export function DatabaseUpdateSection({ client }: { client: VerityClient }) {
  const [database, setDatabase] = useState<ServerDatabase | null | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [tracking, setTracking] = useState<TrackedUpgrade | undefined>(undefined);

  const load = useCallback(
    () =>
      client.getServerDatabase().then(
        (next) => {
          setDatabase(next);
          return next;
        },
        // No Updater, or one too old to report the database: nothing to show.
        () => {
          setDatabase(null);
          return null;
        },
      ),
    [client],
  );
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // Reopened during an upgrade: show its maintenance screen again, but only while its
  // operation runs. A record can outlive it in `requested` (a failed preparation) or
  // mid-upgrade (an interrupted revert); reopening then would cover the app for good.
  useEffect(() => {
    const preparation = database?.preparation;
    const running = database?.running;
    // Verity is online while the backup runs, so nothing else would bring the screen back.
    if (
      tracking === undefined &&
      preparation?.state === 'backing-up' &&
      preparation.idempotencyKey !== dismissedBackups.current &&
      running != null
    ) {
      setTracking({
        idempotencyKey: preparation.idempotencyKey,
        updateId: null,
        fromMajor: running.major,
        toMajor: preparation.toMajor,
      });
      return;
    }
    const upgrade = database?.upgrade;
    if (tracking !== undefined || upgrade == null) return;
    if (upgrade.phase !== 'requested' && !isUnsettledUpgrade(upgrade.phase)) return;
    let cancelled = false;
    void client.getServerUpdates().then(
      (status) => {
        const operation = status.operation;
        if (!cancelled && operation?.updateId === upgrade.updateId && !isEndedOperation(operation))
          setTracking({
            idempotencyKey: '',
            updateId: upgrade.updateId,
            fromMajor: upgrade.fromMajor,
            toMajor: upgrade.toMajor,
          });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
    // `tracking` is left out on purpose: closing the screen must not reopen it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, database]);

  // One key per confirmation: a repeated tap joins the operation it already started.
  const requestKey = useRef('');
  // Kept until a request is answered: one lost to a timeout may have been accepted.
  const confirm = () => {
    if (requestKey.current === '') requestKey.current = `postgres-upgrade-${String(Date.now())}`;
    setConfirming(true);
  };

  const start = async (fromMajor: number, toMajor: number, backup: boolean | undefined) => {
    setError(undefined);
    const idempotencyKey = requestKey.current;
    try {
      const { operation } = await client.requestPostgresUpgrade({
        idempotencyKey,
        toMajor,
        // Holds the Server to the backup the sheet promised.
        ...(backup === true ? { withoutBackup: false } : {}),
      });
      requestKey.current = '';
      setConfirming(false);
      setTracking({ idempotencyKey, updateId: operation?.updateId ?? null, fromMajor, toMajor });
    } catch (cause) {
      // A refusal is an answer; anything else may have been accepted after all.
      if (cause instanceof VerityApiError) requestKey.current = '';
      setConfirming(false);
      setError(startFailure(cause));
      void load();
    }
  };

  // A backup left with "Back to Verity" keeps running; it is not brought back over the
  // app on the next read, only once the Updater runs its upgrade.
  const finished = useCallback(() => {
    if (tracking !== undefined && tracking.updateId === null)
      dismissedBackups.current = tracking.idempotencyKey;
    setTracking(undefined);
    void load();
  }, [load, tracking]);

  // Independent of the card: the status read fails for the whole maintenance window.
  const overlay = tracking ? (
    <PostgresUpgradeOverlay
      client={client}
      upgrade={tracking}
      onFinished={finished}
      onWithoutBackup={async () => {
        try {
          const { operation } = await client.requestPostgresUpgrade({
            idempotencyKey: tracking.idempotencyKey,
            toMajor: tracking.toMajor,
            withoutBackup: true,
          });
          // Without a backup the Server hands over at once; no operation is no start.
          if (operation === null) throw new Error('the upgrade was not handed over');
          setTracking({ ...tracking, updateId: operation.updateId });
        } catch (cause) {
          setTracking(undefined);
          setError(startFailure(cause));
          void load();
        }
      }}
      onTryAgain={() => {
        setTracking(undefined);
        void load().then((next) => {
          // The release may have withdrawn the offer since; say so rather than nothing.
          if (next?.offer?.toMajor === tracking.toMajor) confirm();
          else setError('This upgrade is not offered right now.');
        });
      }}
    />
  ) : null;
  const card = database ? describeDatabaseCard(database) : null;
  if (!database || card === null) return overlay;
  const running = database.running;
  const offer = database.offer;
  const last = database.upgrade;
  const preparation = database.preparation;
  const tag = TAGS[card.tag];
  const issue = preparation?.diagnostic ? diagnosticText(preparation.diagnostic) : undefined;
  return (
    <SettingsGroup title="Database">
      <Card stacked divided>
        <View style={settingsStyles.updateBlock}>
          <CardHead
            title="PostgreSQL"
            subtitle={`Version ${card.version}`}
            trailing={<StatusTag intent={tag.intent} label={tag.label} />}
          />
          <Text variant="bodySmall" tone="muted">
            {card.note}
          </Text>
          {last && isUnsettledUpgrade(last.phase) && tracking === undefined ? (
            <HintBox
              title={`The upgrade to PostgreSQL ${String(last.toMajor)} stopped unfinished`}
              message="Other updates are held until the server administrator settles the database as the operations guide describes."
            >
              <Button
                label="Operations guide"
                variant="text"
                size="compact"
                onPress={openPostgresUpgradeGuide}
              />
            </HintBox>
          ) : null}
          {error ? <HintBox title="Upgrade not started" message={error} /> : null}
          {preparation?.state === 'backing-up' && tracking === undefined ? (
            <HintBox
              title={`Backing up for PostgreSQL ${String(preparation.toMajor)}`}
              message="Verity is creating the encrypted backup. The upgrade starts on its own once it is done."
            />
          ) : null}
          {/* The error above already says why a start just failed. */}
          {preparation?.state === 'failed' &&
          error === undefined &&
          preparation.toMajor === offer?.toMajor &&
          tracking === undefined ? (
            <HintBox
              title={`The upgrade to PostgreSQL ${String(preparation.toMajor)} did not start`}
              message={
                issue
                  ? formatBackupTime(Date.parse(preparation.updatedAt)) +
                    ' · ' +
                    issue.title +
                    '. Nothing changed.'
                  : PREPARATION_FAILURES[preparation.failure ?? 'updater-unavailable']
              }
            >
              {issue ? (
                <>
                  <Text variant="bodySmall" tone="muted">
                    {issue.message} Confirm a successful backup before you retry.
                  </Text>
                  <Button
                    label="View backup details"
                    variant="text"
                    size="compact"
                    onPress={() => router.push('/settings/backup')}
                  />
                </>
              ) : null}
            </HintBox>
          ) : null}
          {last?.phase === 'reverted' && running?.major === last.fromMajor ? (
            <HintBox
              title={`The upgrade to PostgreSQL ${String(last.toMajor)} did not finish`}
              message={last.failure ?? 'Verity kept the previous version.'}
            />
          ) : null}
        </View>
        {offer !== null && running !== null && preparation?.state !== 'backing-up' ? (
          <View style={settingsStyles.updateBlock}>
            <Text variant="title" accessibilityRole="header">
              {`PostgreSQL ${String(offer.toMajor)} available`}
            </Text>
            <Text variant="bodySmall" tone="muted">
              {`Optional. Verity copies your data to PostgreSQL ${String(offer.toMajor)} and checks it before switching. PostgreSQL ${String(running.major)} stays on the server as a fallback.`}
            </Text>
            <Button
              label={
                preparation?.state === 'failed' &&
                preparation.toMajor === offer.toMajor &&
                preparation.diagnostic?.reason === 'incomplete' &&
                database.backup
                  ? 'Retry with backup'
                  : 'Upgrade'
              }
              variant="secondary"
              onPress={confirm}
              fullWidth
            />
          </View>
        ) : null}
      </Card>
      {offer !== null && running !== null ? (
        <ConfirmSheet
          visible={confirming}
          title={`Upgrade to PostgreSQL ${String(offer.toMajor)}?`}
          message={
            database.backup === true
              ? `Verity creates a fresh encrypted backup first. You can keep using Verity while it runs. ${OFFLINE}`
              : database.backup === false
                ? `No backup will be created. Backups are either off or paused. ${OFFLINE}`
                : `No backup will be created. This Verity Server does not create one before the upgrade. ${OFFLINE}`
          }
          confirmLabel={database.backup ? 'Start upgrade' : 'Upgrade without backup'}
          onConfirm={() => start(running.major, offer.toMajor, database.backup)}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
      {overlay}
    </SettingsGroup>
  );
}

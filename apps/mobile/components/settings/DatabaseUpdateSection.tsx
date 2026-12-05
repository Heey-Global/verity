/**
 * The Database group of the Updates screen (ADR 0008 D14). Patch releases of the running
 * major arrive with Server updates, so the only action here is the guided major upgrade
 * the installed release offers. A server without an Updater shows no group at all.
 */
import {
  VerityApiError,
  describeDatabaseCard,
  type ServerDatabase,
  type VerityClient,
} from '@verity/mobile';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { PostgresUpgradeOverlay, type TrackedUpgrade } from './PostgresUpgradeOverlay';
import { SettingsGroup } from './SettingsChrome';
import { settingsStyles } from './settingsStyles';
import { Button, Card, CardHead, ConfirmSheet, HintBox, StatusTag, Text } from '../ui';

const TAGS = {
  'up-to-date': { intent: 'ready', label: 'Up to date' },
  pending: { intent: 'needsSetup', label: 'Update' },
  unsupported: { intent: 'needsSetup', label: 'Unsupported' },
  unknown: { intent: 'unknown', label: 'Unknown' },
} as const;

/** Phases in which the record says the volume is mid-upgrade. */
const UNSETTLED = ['staging', 'staged', 'switching', 'switched', 'releasing', 'reverting'];

export function DatabaseUpdateSection({ client }: { client: VerityClient }) {
  const [database, setDatabase] = useState<ServerDatabase | null | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [tracking, setTracking] = useState<TrackedUpgrade | undefined>(undefined);

  const load = useCallback(
    () =>
      client.getServerDatabase().then(
        (next) => setDatabase(next),
        // No Updater, or one too old to report the database: nothing to show.
        () => setDatabase(null),
      ),
    [client],
  );
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // Reopened during an upgrade: show its maintenance screen again. A record left in
  // `requested` by a failed preparation is only live while its operation still runs.
  useEffect(() => {
    const upgrade = database?.upgrade;
    if (tracking !== undefined || upgrade == null) return;
    const track = () =>
      setTracking({
        updateId: upgrade.updateId,
        fromMajor: upgrade.fromMajor,
        toMajor: upgrade.toMajor,
      });
    if (UNSETTLED.includes(upgrade.phase)) {
      track();
      return;
    }
    if (upgrade.phase !== 'requested') return;
    let cancelled = false;
    void client.getServerUpdates().then(
      (status) => {
        const operation = status.operation;
        if (
          !cancelled &&
          operation?.updateId === upgrade.updateId &&
          !['completed', 'failed', 'rolled-back'].includes(operation.state)
        )
          track();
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
  const confirm = () => {
    requestKey.current = `postgres-upgrade-${String(Date.now())}`;
    setConfirming(true);
  };

  const start = async (fromMajor: number, toMajor: number) => {
    setError(undefined);
    try {
      const operation = await client.requestPostgresUpgrade({
        idempotencyKey: requestKey.current,
        toMajor,
      });
      setConfirming(false);
      setTracking({ updateId: operation.updateId, fromMajor, toMajor });
    } catch (cause) {
      setConfirming(false);
      setError(
        cause instanceof VerityApiError && cause.status === 409
          ? 'Another update is running, or this upgrade is no longer offered. Try again later.'
          : 'Could not start the upgrade.',
      );
      void load();
    }
  };

  const finished = useCallback(() => {
    setTracking(undefined);
    void load();
  }, [load]);

  // Independent of the card: the status read fails for the whole maintenance window.
  const overlay = tracking ? (
    <PostgresUpgradeOverlay
      client={client}
      upgrade={tracking}
      onFinished={finished}
      onTryAgain={() => {
        finished();
        confirm();
      }}
    />
  ) : null;
  const card = database ? describeDatabaseCard(database) : null;
  if (!database || card === null) return overlay;
  const running = database.running;
  const offer = database.offer;
  const last = database.upgrade;
  const tag = TAGS[card.tag];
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
          {last?.phase === 'reverted' && running?.major === last.fromMajor ? (
            <HintBox
              title={`The upgrade to PostgreSQL ${String(last.toMajor)} did not finish`}
              message={last.failure ?? 'Verity kept the previous version.'}
            />
          ) : null}
        </View>
        {offer !== null && running !== null ? (
          <View style={settingsStyles.updateBlock}>
            <Text variant="title" accessibilityRole="header">
              {`PostgreSQL ${String(offer.toMajor)} available`}
            </Text>
            <Text variant="bodySmall" tone="muted">
              {`Optional. Verity copies your data to PostgreSQL ${String(offer.toMajor)} and checks it before switching. PostgreSQL ${String(running.major)} stays on the server as a fallback.`}
            </Text>
            {error ? <HintBox title="Upgrade not started" message={error} /> : null}
            <Button label="Upgrade" variant="secondary" onPress={confirm} fullWidth />
          </View>
        ) : null}
      </Card>
      {offer !== null && running !== null ? (
        <ConfirmSheet
          visible={confirming}
          title={`Upgrade to PostgreSQL ${String(offer.toMajor)}?`}
          message="Verity is offline while your data is copied and checked. This takes a few minutes, longer for large databases. The app shows the progress until Verity is back."
          confirmLabel="Start upgrade"
          onConfirm={() => start(running.major, offer.toMajor)}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
      {overlay}
    </SettingsGroup>
  );
}

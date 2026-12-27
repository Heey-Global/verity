/**
 * The maintenance screen of a PostgreSQL major upgrade (ADR 0008 D14). While the data is
 * transferred Verity is offline, so this covers the app until the upgrade is kept or put
 * back. Progress is read from the Server's update operation and the upgrade record; while
 * Verity does not answer, the transfer is what is happening.
 */
import {
  describePreparation,
  describeUpgradeProgress,
  UPGRADE_STEPS,
  type UpgradeProgress,
  type VerityClient,
} from '@verity/mobile';
import { router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { useEffect, useState } from 'react';
import { DOCS_BASE_URL } from '@verity/events';
import { Image, Linking, Modal, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SettingsBody } from './SettingsChrome';
import { diagnosticText } from './backup/diagnosticText';
import { Icon } from '../Icon';
import { BrandTile, Button, PhaseBar, Text } from '../ui';

const VERITY_MARK = require('../../assets/brand/verity-v-mark.png') as number;
const VERITY_MARK_RATIO = 240 / 168;
const UPGRADE_POLL_MS = 3_000;
/** How many reads may show nothing that can still move the upgrade on before the screen
 *  stops waiting and says what the Database card says on the next visit. */
const SETTLE_POLLS = 20;
/** Device and server clocks may disagree a little; a record this much older still counts,
 *  while an earlier attempt's record is older than that. */
const CLOCK_SKEW_MS = 30_000;

/** The guide for settling an upgrade by hand, in this repository's docs. */
export const POSTGRES_UPGRADE_GUIDE_PATH = 'docs/runbooks/postgres-major-upgrade.md';
export function openPostgresUpgradeGuide(): void {
  void Linking.openURL(`${DOCS_BASE_URL}${POSTGRES_UPGRADE_GUIDE_PATH}`).catch(() => undefined);
}

export interface TrackedUpgrade {
  /** The request's key, which names the Server's pre-update backup. */
  readonly idempotencyKey: string;
  /** The Updater's operation; `null` while the Server is still taking the backup. */
  readonly updateId: string | null;
  readonly fromMajor: number;
  readonly toMajor: number;
}

type OverlayProgress =
  | UpgradeProgress
  | { readonly kind: 'backup-failed'; issue?: ReturnType<typeof diagnosticText> | undefined };

export function PostgresUpgradeOverlay({
  client,
  upgrade,
  onFinished,
  onTryAgain,
  onWithoutBackup,
}: {
  client: VerityClient;
  upgrade: TrackedUpgrade;
  /** Kept or put back, and the user has seen it. */
  onFinished: () => void;
  onTryAgain: () => void;
  /** After a failed backup: request the same upgrade again without one. */
  onWithoutBackup: () => Promise<void>;
}) {
  // An upgrade handed over without a backup starts at the download, not the backup.
  const [progress, setProgress] = useState<OverlayProgress>({
    kind: 'running',
    step: upgrade.updateId === null ? 0 : 1,
  });
  // Learned from the Server once it has handed the request to the Updater.
  const [handedOver, setHandedOver] = useState<string | null>(null);
  const updateId = upgrade.updateId ?? handedOver;

  // Verity serves normally while the backup runs; only the Server's record moves it on.
  useEffect(() => {
    if (updateId !== null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unknown = 0;
    const watchedSince = Date.now();
    const poll = async () => {
      const database = await client.getServerDatabase().catch(() => undefined);
      // The backup leaves Verity online. Offline here means the Server handed over
      // between two reads and the transfer has begun; it reports the operation again
      // once Verity is back, so this is never counted as a missing record.
      const offline =
        database === undefined &&
        !(await client.getServerUpdates().then(
          () => true,
          () => false,
        ));
      if (cancelled) return;
      const next = describePreparation(upgrade.idempotencyKey, database?.preparation);
      // A Server that could keep its record only in memory forgets it with the upgrade's
      // restart; the Updater's own record of an upgrade to this major since says it ran.
      const ran = database?.upgrade;
      if (
        next.kind === 'unknown' &&
        ran != null &&
        ran.toMajor === upgrade.toMajor &&
        Date.parse(ran.updatedAt) >= watchedSince - CLOCK_SKEW_MS
      ) {
        setProgress({ kind: 'running', step: 1 });
        setHandedOver(ran.updateId);
        return;
      }
      // Only a record that is gone counts. A status read that keeps failing says nothing
      // about the backup, which may still hand over; the screen can be left meanwhile.
      unknown = next.kind === 'unknown' ? unknown + 1 : 0;
      if (next.kind === 'handed-over') {
        // The Updater owns it from here: the download, not the backup.
        setProgress({ kind: 'running', step: 1 });
        setHandedOver(next.updateId);
      } else if (next.kind === 'backup-failed')
        setProgress({
          kind: 'backup-failed',
          issue: database?.preparation?.diagnostic
            ? diagnosticText(database.preparation.diagnostic)
            : undefined,
        });
      else if (next.kind === 'not-started' || unknown >= SETTLE_POLLS)
        // A record that never shows up again leaves nothing to wait for; the backup runs
        // before anything changes, so the database is untouched either way.
        setProgress({ kind: 'failed', reason: null, outcome: 'untouched' });
      else {
        setProgress({ kind: 'running', step: offline ? 2 : 0 });
        timer = setTimeout(() => void poll(), UPGRADE_POLL_MS);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, upgrade.idempotencyKey, upgrade.toMajor, updateId]);

  useEffect(() => {
    if (updateId === null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settling = 0;
    const poll = async () => {
      // Settled separately: a Server that is back but cannot read the record still
      // reports its operation, and that is not the offline transfer.
      const [status, database] = await Promise.allSettled([
        client.getServerUpdates(),
        client.getServerDatabase(),
      ]);
      // The gateway answers 503 for the whole window; that is the transfer.
      const reachable = status.status === 'fulfilled';
      let next: UpgradeProgress = describeUpgradeProgress({
        updateId,
        operation: reachable ? status.value.operation : undefined,
        upgrade: database.status === 'fulfilled' ? database.value.upgrade : undefined,
        reachable,
      });
      const reason =
        database.status === 'fulfilled' ? (database.value.upgrade?.failure ?? null) : null;
      if (cancelled) return;
      settling = next.kind === 'running' && next.settling ? settling + 1 : 0;
      if (next.kind === 'running' && next.settling && settling >= SETTLE_POLLS)
        next = { kind: 'failed', reason, outcome: next.settling };
      setProgress(next);
      if (next.kind === 'running') timer = setTimeout(() => void poll(), UPGRADE_POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, updateId]);

  // A kept upgrade needs no screen of its own: the Database card shows the new version.
  useEffect(() => {
    if (progress.kind === 'done') onFinished();
  }, [progress.kind, onFinished]);

  const failed = progress.kind === 'failed' ? progress : null;
  // Until the Updater has the request, Verity has not gone into maintenance for it; a
  // device that merely lost its own network must still be able to leave.
  const backingUp = progress.kind === 'running' && updateId === null;
  if (progress.kind === 'backup-failed')
    return (
      <Modal visible animationType="fade" onRequestClose={onFinished}>
        <BackupFailedView
          issue={progress.issue}
          upgrade={upgrade}
          onCancel={onFinished}
          onWithoutBackup={async () => {
            // The new operation moves the screen on; until then the button shows it waits.
            await onWithoutBackup();
            setProgress({ kind: 'running', step: 1 });
          }}
        />
      </Modal>
    );
  return (
    <Modal
      visible
      animationType="fade"
      // Verity serves normally while the backup runs, so the screen may be left then.
      onRequestClose={failed || backingUp ? onFinished : () => undefined}
    >
      <MaintenanceView
        upgrade={upgrade}
        step={progress.kind === 'running' ? progress.step : UPGRADE_STEPS.length - 1}
        failed={failed}
        leavable={backingUp}
        onBack={onFinished}
        onTryAgain={onTryAgain}
      />
    </Modal>
  );
}

function MaintenanceView({
  upgrade,
  step,
  failed,
  leavable,
  onBack,
  onTryAgain,
}: {
  upgrade: TrackedUpgrade;
  step: number;
  failed: Extract<UpgradeProgress, { kind: 'failed' }> | null;
  /** Before the hand-over: the screen may be left, Verity is not in maintenance for it. */
  leavable: boolean;
  onBack: () => void;
  onTryAgain: () => void;
}) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const [details, setDetails] = useState(true);
  const [copied, setCopied] = useState(false);
  const reason = failed?.reason ?? null;
  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.center} accessibilityLiveRegion="polite">
        <View style={styles.tile}>
          <BrandTile tone={failed ? 'attention' : 'signature'}>
            {failed ? (
              <Icon name="alert-circle" size={40} color={theme.colors.attention} />
            ) : (
              <Image source={VERITY_MARK} accessibilityIgnoresInvertColors style={styles.mark} />
            )}
          </BrandTile>
        </View>
        <Text style={styles.headline} accessibilityRole="header">
          {failed
            ? 'Upgrade did not finish'
            : step === 0
              ? 'Creating backup'
              : 'Upgrading database'}
        </Text>
        <Text style={styles.lead}>
          {!failed
            ? `PostgreSQL ${String(upgrade.fromMajor)} → ${String(upgrade.toMajor)}`
            : failed.outcome === 'put-back'
              ? `Verity is running on PostgreSQL ${String(upgrade.fromMajor)} again. Your data is unchanged.`
              : failed.outcome === 'untouched'
                ? `Verity kept running on PostgreSQL ${String(upgrade.fromMajor)}. Nothing was changed.`
                : 'The upgrade stopped before it was settled. The server administrator has to settle the database as the operations guide describes.'}
        </Text>
        {failed ? (
          reason !== null ? (
            <View style={styles.details}>
              <View style={styles.links}>
                <Button
                  label={details ? 'Hide details' : 'Details'}
                  variant="text"
                  size="compact"
                  onPress={() => setDetails((value) => !value)}
                />
                <Button
                  label={copied ? 'Copied' : 'Copy details'}
                  icon="copy"
                  variant="text"
                  size="compact"
                  onPress={() => void Clipboard.setStringAsync(reason).then(() => setCopied(true))}
                />
              </View>
              {details ? (
                <Text variant="bodySmall" tone="muted" selectable style={styles.centered}>
                  {reason}
                </Text>
              ) : null}
            </View>
          ) : null
        ) : (
          <View style={styles.phases}>
            <PhaseBar phases={UPGRADE_STEPS} current={step} />
          </View>
        )}
      </View>
      <View style={styles.footer}>
        {failed ? (
          <>
            <Button label="Back to Verity" onPress={onBack} fullWidth />
            {failed.outcome === 'unsettled' ? (
              <Button
                label="Operations guide"
                variant="secondary"
                onPress={openPostgresUpgradeGuide}
                fullWidth
              />
            ) : (
              <Button label="Try again" variant="secondary" onPress={onTryAgain} fullWidth />
            )}
          </>
        ) : (
          <>
            <Text variant="footnote" tone="muted" style={styles.centered}>
              {step === 0
                ? 'Verity stays online while the encrypted backup runs.'
                : 'Verity is offline until the upgrade is done. You can close the app.'}
            </Text>
            {leavable ? (
              <Button label="Back to Verity" variant="secondary" onPress={onBack} fullWidth />
            ) : null}
          </>
        )}
      </View>
    </View>
  );
}

/** The backup failed before anything changed; going on without one is a choice. */
function BackupFailedView({
  issue,
  upgrade,
  onCancel,
  onWithoutBackup,
}: {
  upgrade: TrackedUpgrade;
  onCancel: () => void;
  onWithoutBackup: () => Promise<void>;
  issue?: ReturnType<typeof diagnosticText> | undefined;
}) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const [starting, setStarting] = useState(false);
  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <SettingsBody contentContainerStyle={styles.failureScroll}>
        <View style={styles.failureCenter} accessibilityLiveRegion="polite">
          <View style={styles.tile}>
            <BrandTile tone="attention">
              <Icon name="alert-circle" size={40} color={theme.colors.attention} />
            </BrandTile>
          </View>
          <Text style={styles.headline} accessibilityRole="header">
            Backup failed
          </Text>
          <Text style={styles.lead}>
            {`The upgrade hasn’t started. Verity is still running on PostgreSQL ${String(upgrade.fromMajor)} and your data is unchanged.`}
          </Text>
          {issue ? (
            <View style={styles.details}>
              <Text variant="title" style={styles.centered}>
                {issue.title}
              </Text>
              <Text style={styles.lead}>{issue.message}</Text>
              <Button
                label="View backup details"
                variant="text"
                size="compact"
                onPress={() => {
                  onCancel();
                  router.push('/settings/backup');
                }}
              />
            </View>
          ) : null}
        </View>
        <View style={styles.footer}>
          <Text variant="footnote" tone="muted" style={styles.centered}>
            Continuing skips the backup for this upgrade.
          </Text>
          <Button
            label="Upgrade without backup"
            loading={starting}
            disabled={starting}
            onPress={() => {
              setStarting(true);
              void onWithoutBackup().finally(() => setStarting(false));
            }}
            fullWidth
          />
          <Button label="Cancel" variant="secondary" onPress={onCancel} fullWidth />
        </View>
      </SettingsBody>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    backgroundColor: theme.colors.background,
    paddingHorizontal: theme.spacing.lg,
  },
  failureScroll: { flexGrow: 1 },
  failureCenter: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.sm,
    paddingTop: theme.spacing.lg,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: theme.spacing.sm },
  tile: { marginBottom: theme.spacing.md },
  mark: { width: 40, height: 40 / VERITY_MARK_RATIO },
  headline: { ...theme.typography.display, color: theme.colors.text, textAlign: 'center' },
  lead: { ...theme.typography.body, color: theme.colors.textMuted, textAlign: 'center' },
  // PhaseBar fills a wrapping row (as on the QA page).
  phases: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: theme.spacing.lg,
  },
  details: { alignSelf: 'stretch', gap: theme.spacing.sm, marginTop: theme.spacing.md },
  links: { flexDirection: 'row', justifyContent: 'center', gap: theme.spacing.md },
  footer: { gap: theme.spacing.sm, paddingVertical: theme.spacing.lg },
  centered: { textAlign: 'center' },
}));

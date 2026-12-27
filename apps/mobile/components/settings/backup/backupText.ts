// What the backup screens say about the server's backup status. Kept apart from
// the screens so the Settings row, the status page and the restore test agree on
// every word, and so the wording can be tested without rendering.
import type { BackupProbeJob, BackupStatus } from '@verity/mobile';

import type { StatusIntent } from '../../ui/Status';

type Available = Extract<BackupStatus, { available: true }>;

// Older servers report when the estimate was made but cannot flag stale estimates.
export function outdatedEstimate(status: Available): boolean {
  const estimate = status.manual?.estimate;
  return !!estimate && (estimate.stale ?? estimate.at < (status.attempt?.startedAt ?? 0));
}

/** "Today 14:00", "Yesterday 08:00", "Tomorrow 02:00" or "21 Oct, 14:00" in the
 *  device's locale. Days are calendar days, so a DST change does not shift them. */
export function formatBackupTime(
  timestamp: number,
  now: number = Date.now(),
  { inline = false }: { inline?: boolean } = {},
): string {
  const date = new Date(timestamp);
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const day = (offset: number): number => {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() + offset);
    return start.getTime();
  };
  // Inside a sentence ("Last backup today 14:00") only the relative word is lowered.
  const relative = (word: string): string => `${inline ? word.toLowerCase() : word} ${time}`;
  if (timestamp >= day(1) && timestamp < day(2)) return relative('Tomorrow');
  if (timestamp >= day(0) && timestamp < day(1)) return relative('Today');
  if (timestamp >= day(-1) && timestamp < day(0)) return relative('Yesterday');
  const label = date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return `${label}, ${time}`;
}

/** "Every 6 h" for a row value; "every 6 hours" inside a sentence. */
export function formatInterval(intervalMs: number, style: 'short' | 'long' = 'short'): string {
  const hours = Math.round(intervalMs / 3600000);
  if (style === 'short') return hours === 24 ? 'Once a day' : `Every ${String(hours)} h`;
  if (hours === 24) return 'once a day';
  return hours === 1 ? 'every hour' : `every ${String(hours)} hours`;
}

/** The fixed choices of the interval sheet, inside the server's 1–24 h range. */
export const INTERVAL_CHOICES = [1, 3, 6, 12, 24].map((hours) => hours * 3600000);
export const DEFAULT_INTERVAL_MS = 6 * 3600000;

/** After a confirmation whose outcome this device cannot prove (a lost reply, a
 *  retry, another administrator's device): the restore test settles it. */
export const KEY_OUTCOME_UNKNOWN =
  'Backup is on, but this device could not confirm which key it uses. Run a restore test with the key you saved.';

/** A short title and one sentence per server alert code (docs/BACKUP_API.md). */
export function backupAlertText(code: string): { title: string; message: string } {
  switch (code) {
    case 'incomplete-backup':
      return {
        title: 'Incomplete backup',
        message:
          'Some project data could not be saved or verified. Only full backups are eligible for restore tests.',
      };
    case 'stale-backup':
      return {
        title: 'No recent backup',
        message: 'Check the last attempt and make sure scheduled backups are running.',
      };
    case 'consecutive-failures':
      return {
        title: 'Backups keep failing',
        message: 'Ask your administrator to check the server log for the last attempt.',
      };
    case 'destination-unavailable':
      return {
        title: 'Backup folder not found',
        message: 'The backup folder on the server is missing or not mounted.',
      };
    case 'destination-unwritable':
      return {
        title: 'Backup folder is read-only',
        message: 'Check the permissions of the backup folder on the server.',
      };
    case 'insufficient-space':
      return {
        title: 'Not enough space',
        message: 'The next backup may not fit. Free disk space on the server.',
      };
    case 'identity-unreadable':
      return {
        title: 'Server identity unreadable',
        message: 'Run the Verity installer on the server again to repair it.',
      };
    case 'probe-overdue':
      return {
        title: 'Not tested recently',
        message: 'Run a restore test to check your backup and recovery key.',
      };
    case 'secrets-key-not-escrowed':
      return {
        title: 'Stored secrets not backed up',
        message:
          'The key for secrets stored in Verity is not in the latest backup. Check that the agent gateway is running and up to date.',
      };
    case 'secrets-key-escrow-refused':
      return {
        title: 'Stored secrets not backed up',
        message:
          'The agent gateway keeps the key for an earlier recovery key and refuses the current one. Only an administrator on the server can reset this.',
      };
    case 'maintenance-failed':
      return {
        title: 'Old backups not cleaned up',
        message: 'Cleaning up old backups failed. Check the server logs.',
      };
    default:
      return { title: 'Backup needs attention', message: 'Check the server logs.' };
  }
}

/** Why copying to Verity Backup fails, and what the operator can do about it. */
export function remoteFailureText(failure: { code: string; since: number }): {
  title: string;
  message: string;
  action: 'retry' | 'new-key';
} {
  const since = formatBackupTime(failure.since, Date.now(), { inline: true });
  switch (failure.code) {
    case 'unreachable':
      return {
        title: 'Uplink not reachable',
        message: `No connection since ${since}. The server keeps trying and then uploads the newest backup.`,
        action: 'retry',
      };
    case 'insecure-transport':
      return {
        title: 'No secure connection',
        message:
          'The connection to Uplink could not be verified as authentic and quantum-safe, so nothing was sent. A proxy or firewall in between can cause this.',
        action: 'retry',
      };
    case 'not-entitled':
      return {
        title: 'Not included in your subscription',
        message: 'New backups stay on this server only. Check your subscription in Verity Premium.',
        action: 'retry',
      };
    case 'quota-exceeded':
      return {
        title: 'Verity Backup is full',
        message: 'New backups stay on this server only until space is free again.',
        action: 'retry',
      };
    case 'not-post-quantum':
      return {
        title: 'Backup not accepted',
        message:
          'It did not pass the check for quantum-safe encryption, so it was not copied. If this stays, create a new recovery key in Options.',
        action: 'retry',
      };
    case 'new-key-required':
      return {
        title: 'New recovery key needed',
        message: 'The current key is not safe enough for a remote copy. Nothing was sent.',
        action: 'new-key',
      };
    default:
      return {
        title: 'Upload failed',
        message: `Not copied since ${since}. The server keeps trying. If this stays, check the server log.`,
        action: 'retry',
      };
  }
}

/** The Settings row: one line under the title and a status tag. */
export function backupRowSummary(
  status: BackupStatus,
  now: number = Date.now(),
): { subtitle: string; status: { intent: StatusIntent; label: string } } {
  if (!status.available)
    return {
      subtitle:
        status.reason === 'installer-required'
          ? 'Server preparation needed'
          : 'Check server status',
      status: { intent: 'needsSetup', label: 'Needs attention' },
    };
  if (!status.configured)
    return { subtitle: 'Not set up', status: { intent: 'needsSetup', label: 'Set up' } };
  const subtitle =
    status.lastSuccess != null
      ? `Last backup ${formatBackupTime(status.lastSuccess, now, { inline: true })}`
      : status.capturing === true
        ? 'First backup running'
        : status.paused || status.attempt?.failure || status.manual
          ? 'No successful backup yet'
          : 'First backup starts shortly';
  if (status.alerts.length > 0 || (status.remote?.enabled && status.remote.failure))
    return { subtitle, status: { intent: 'needsSetup', label: 'Needs attention' } };
  if (status.paused === true) return { subtitle, status: { intent: 'optional', label: 'Paused' } };
  return { subtitle, status: { intent: 'ready', label: 'On' } };
}

/** The three status rows of the backup page. */
export function backupStatusRows(
  status: Available,
  now: number = Date.now(),
): { title: string; value: string; intent: StatusIntent }[] {
  const interval = status.intervalMs ?? DEFAULT_INTERVAL_MS;
  const last: { value: string; intent: StatusIntent } =
    status.lastSuccess != null
      ? {
          value: formatBackupTime(status.lastSuccess, now),
          intent: status.alerts.includes('stale-backup') ? 'needsSetup' : 'ready',
        }
      : status.manual
        ? { value: 'Never', intent: 'unknown' }
        : status.capturing === true
          ? { value: 'Running', intent: 'transient' }
          : { value: 'Not yet', intent: 'unknown' };
  const next =
    status.paused === true
      ? 'Paused'
      : status.capturing === true
        ? status.manual
          ? 'After this run'
          : 'Running now'
        : status.manual
          ? status.manual.nextAttemptAt == null
            ? 'Unknown'
            : status.manual.nextAttemptAt <= now
              ? 'Due now'
              : formatBackupTime(status.manual.nextAttemptAt, now)
          : status.lastSuccess == null || status.lastSuccess + interval <= now
            ? 'Shortly'
            : `About ${formatBackupTime(status.lastSuccess + interval, now, { inline: true })}`;
  const test: { value: string; intent: StatusIntent } = probeRunning(status.probe)
    ? { value: 'Running', intent: 'transient' }
    : status.lastProbe != null
      ? { value: formatBackupTime(status.lastProbe.finishedAt, now), intent: 'ready' }
      : { value: 'Not tested', intent: 'unknown' };
  const secretsKey: { title: string; value: string; intent: StatusIntent }[] =
    status.secretsKey === undefined
      ? []
      : [
          status.secretsKey.current
            ? { title: 'Stored secrets', value: 'Included', intent: 'ready' }
            : { title: 'Stored secrets', value: 'Not included', intent: 'needsSetup' },
        ];
  return [
    { title: 'Last backup', ...last },
    { title: 'Next backup', value: next, intent: 'unknown' },
    { title: 'Restore test', ...test },
    ...secretsKey,
  ];
}

/**
 * Shown for a while after the Secret Safe moved its key to a new recovery key. Every
 * replacement shows it, so one the administrator did not make does not go unnoticed.
 */
export function secretsKeyReplacedNotice(
  status: Available,
  now: number = Date.now(),
): { title: string; message: string } | undefined {
  const replacedAt = status.secretsKey?.replacedAt;
  if (replacedAt == null) return undefined;
  return {
    title: `Recovery key replaced ${formatBackupTime(replacedAt, now, { inline: true })}`,
    message:
      'Secrets stored in Verity can now only be recovered with the new recovery key. If no administrator replaced it, treat the server as compromised.',
  };
}

const PROBE_PHASES: Record<string, string> = {
  selecting: 'Finding the newest backup',
  release: 'Checking the server version',
  staging: 'Unpacking the backup',
  identity: 'Checking the server identity',
  git: 'Checking projects',
  database: 'Checking the database',
  revocations: 'Checking removed devices',
  cleanup: 'Cleaning up',
};

/** "Checking the database" and "Step 6 of 8" for a running restore test. */
export function probePhaseText(phase: string): { title: string; step: string } {
  const phases = Object.keys(PROBE_PHASES);
  const index = phases.indexOf(phase);
  if (index < 0) return { title: 'Checking the backup', step: 'In progress' };
  return {
    title: PROBE_PHASES[phase]!,
    step: `Step ${String(index + 1)} of ${String(phases.length)}`,
  };
}

/** Why a finished restore test did not pass. */
export function probeFailureText(job: BackupProbeJob): { title: string; message: string } {
  if (job.status === 'cancelled') return { title: 'Test cancelled', message: 'Nothing changed.' };
  switch (job.error) {
    case 'timed-out':
      return { title: 'Test took too long', message: 'Try again when the server is less busy.' };
    case 'interrupted':
      return {
        title: 'Test interrupted',
        message: 'The server restarted during the test. Try again.',
      };
    case 'cleanup-failed':
      return {
        title: 'Test could not clean up',
        message: 'The check ran, but temporary files were left on the server.',
      };
    default:
      return {
        title: 'Test failed',
        message: 'The recovery key may be wrong, or the backup cannot be read.',
      };
  }
}

export function probeRunning(job: BackupProbeJob | null | undefined): boolean {
  return job?.status === 'running' || job?.status === 'cancelling';
}

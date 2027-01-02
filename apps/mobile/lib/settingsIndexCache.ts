// What the Settings index last showed in full, so reopening it paints every row
// at once instead of waiting for the server again. Held in memory only: it says
// what this person may see on this server, and is dropped when either changes.
import type { AuditHealth, BackupStatus, SecretStatus, VeritySettings } from '@verity/mobile';

import { subscribeAuthToken } from './authToken';
import { getBrowserSession, subscribeBrowserSession } from './browserSession';

/** How long to wait for the person's role. After that the rows everyone has
 *  appear under the loading line, so a hanging server cannot lock anyone out of
 *  changing its address. */
export const SETTINGS_WAIT_MS = 8_000;

export type SettingsIndexSnapshot = {
  access: 'allowed' | 'denied';
  settings: VeritySettings | null;
  secretStatus: SecretStatus | undefined;
  auditHealth: AuditHealth | null;
  backup: BackupStatus | null;
  approvalDeviceCount: number | null;
  connectedCount: number | undefined;
  uplinkState: 'active' | 'rejected' | 'pending';
  /** Which optional rows the server definitely answered for, shown or not. */
  answered: { approvals: boolean; audit: boolean; backup: boolean };
};

let cached:
  { baseUrl: string | null; identity: string; snapshot: SettingsIndexSnapshot } | undefined;
let signIns = 0;

/** The person the next answers belong to; pass it back to {@link rememberSettingsIndex}. */
export function settingsIndexIdentity(): string {
  // A browser session can be replaced without a sign-out, which notifies nobody.
  return `${signIns}:${getBrowserSession()?.tokenId ?? ''}`;
}

export function recallSettingsIndex(baseUrl: string | null): SettingsIndexSnapshot | undefined {
  return cached?.baseUrl === baseUrl && cached.identity === settingsIndexIdentity()
    ? cached.snapshot
    : undefined;
}

/** Ignored when the sign-in changed since `forIdentity` was taken. */
export function rememberSettingsIndex(
  baseUrl: string | null,
  forIdentity: string,
  snapshot: SettingsIndexSnapshot,
): void {
  if (forIdentity === settingsIndexIdentity())
    cached = { baseUrl, identity: forIdentity, snapshot };
}

export function forgetSettingsIndex(): void {
  signIns += 1;
  cached = undefined;
}

subscribeAuthToken(forgetSettingsIndex);
subscribeBrowserSession(forgetSettingsIndex);

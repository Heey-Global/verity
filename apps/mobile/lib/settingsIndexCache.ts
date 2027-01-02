// What the Settings index last showed in full, so reopening it paints every row
// at once instead of waiting for the server again. Held in memory only: it says
// what this person may see on this server, and is dropped when either changes.
import type { AuditHealth, BackupStatus, SecretStatus, VeritySettings } from '@verity/mobile';

import { subscribeAuthToken } from './authToken';
import { subscribeBrowserSession } from './browserSession';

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
};

let cached: { baseUrl: string | null; snapshot: SettingsIndexSnapshot } | undefined;
let identity = 0;

/** The person the next answers belong to; pass it back to {@link rememberSettingsIndex}. */
export function settingsIndexIdentity(): number {
  return identity;
}

export function recallSettingsIndex(baseUrl: string | null): SettingsIndexSnapshot | undefined {
  return cached?.baseUrl === baseUrl ? cached.snapshot : undefined;
}

/** Ignored when the sign-in changed since `forIdentity` was taken. */
export function rememberSettingsIndex(
  baseUrl: string | null,
  forIdentity: number,
  snapshot: SettingsIndexSnapshot,
): void {
  if (forIdentity === identity) cached = { baseUrl, snapshot };
}

export function forgetSettingsIndex(): void {
  identity += 1;
  cached = undefined;
}

subscribeAuthToken(forgetSettingsIndex);
subscribeBrowserSession(forgetSettingsIndex);

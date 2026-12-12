import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const OPEN_CODE_TURN_GRANTS_FILE = 'opencode-turn-grants.json';
export const OPEN_CODE_TURN_BADGE_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export function openCodeTurnBadgeDigest(badge: string): string {
  return createHash('sha256').update(`verity.turn-capability.v1\0${badge}`).digest('hex');
}

interface OpenCodeTurnGrant {
  digest: string;
  projectId: string;
  userId: string;
  connectionId: string;
  expiresAt: number;
}

export async function hasOpenCodeTurnGrant(
  path: string,
  request: Omit<OpenCodeTurnGrant, 'digest' | 'expiresAt'> & { badge: string },
): Promise<boolean> {
  const digest = openCodeTurnBadgeDigest(request.badge);
  try {
    const grants: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!Array.isArray(grants)) return false;
    const now = Date.now();
    return grants.some((item: unknown) => {
      if (typeof item !== 'object' || item === null) return false;
      const grant = item as Partial<OpenCodeTurnGrant>;
      return (
        grant.digest === digest &&
        grant.projectId === request.projectId &&
        grant.userId === request.userId &&
        grant.connectionId === request.connectionId &&
        typeof grant.expiresAt === 'number' &&
        Number.isSafeInteger(grant.expiresAt) &&
        grant.expiresAt > now
      );
    });
  } catch {
    // Missing or unreadable grant state denies named accounts.
    return false;
  }
}

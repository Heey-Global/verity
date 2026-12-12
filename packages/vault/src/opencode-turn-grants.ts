import { createHash } from 'node:crypto';
import { createConnection } from 'node:net';
import { basename, dirname, join } from 'node:path';

export const OPEN_CODE_TURN_BADGE_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export function openCodeTurnBadgeDigest(badge: string): string {
  return createHash('sha256').update(`verity.turn-capability.v1\0${badge}`).digest('hex');
}

export function deriveOpenCodeTurnBadge(turnCapability: string): string {
  return createHash('sha256')
    .update(`verity.opencode-turn.v1\0${turnCapability}`)
    .digest('base64url');
}

export function openCodeTurnGrantSocketPath(controlSocket: string): string {
  const name = createHash('sha256').update(basename(controlSocket)).digest('hex').slice(0, 16);
  return join(dirname(controlSocket), `oc-${name}.sock`);
}

export interface OpenCodeTurnGrant {
  digest: string;
  projectId: string;
  userId: string;
  connectionId: string;
}

export async function hasOpenCodeTurnGrant(
  path: string,
  request: Omit<OpenCodeTurnGrant, 'digest'> & { badge: string },
): Promise<boolean> {
  const { badge, ...identity } = request;
  return new Promise((resolve) => {
    const socket = createConnection(path);
    const finish = (allowed: boolean) => {
      socket.destroy();
      resolve(allowed);
    };
    socket.setTimeout(1_000);
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
    socket.once('end', () => finish(false));
    socket.once('close', () => finish(false));
    socket.once('connect', () =>
      socket.write(JSON.stringify({ ...identity, digest: openCodeTurnBadgeDigest(badge) }) + '\n'),
    );
    socket.once('data', (data) => finish(data.toString('utf8') === '1'));
  });
}

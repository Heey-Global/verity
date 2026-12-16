import type { PermissionDecision } from '../api.js';

type ReleaseException = {
  command: string;
  packages: string[];
  days: number;
  waitEnds: string | null;
};

// The server supplies structured identities and policy, but embeds dates in the
// command for older clients. Never infer a one-time grant from command text.
// Unless every timestamp matches its package, leave that text intact.
function releaseException(
  command: string,
  packages: unknown,
  days: unknown,
): ReleaseException | null {
  if (
    typeof days !== 'number' ||
    !Number.isFinite(days) ||
    days < 3 ||
    days > 3650 ||
    !Array.isArray(packages) ||
    packages.length === 0 ||
    !packages.every((item): item is string => typeof item === 'string' && item.length > 0)
  )
    return null;
  const fallback = { command, packages, days, waitEnds: null };
  const marker = `\nRelease-age exception for this installation only (${days} days):\n`;
  const start = command.lastIndexOf(marker);
  if (start <= 0) return fallback;
  const lines = command.slice(start + marker.length).split('\n');
  if (lines.length !== packages.length) return fallback;
  let latest = -Infinity;
  for (const [index, identity] of packages.entries()) {
    const prefix = `${identity}: available `;
    const line = lines[index]!;
    if (!line.startsWith(prefix)) return fallback;
    const iso = line.slice(prefix.length);
    const time = Date.parse(iso);
    if (!Number.isFinite(time) || new Date(time).toISOString() !== iso) return fallback;
    latest = Math.max(latest, time);
  }
  // Round up so we never suggest the version is eligible a fraction too early.
  const date = new Date(Math.ceil(latest / 1000) * 1000);
  const day = date.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  return {
    command: command.slice(0, start),
    packages,
    days,
    waitEnds: `${day} at ${date.toISOString().slice(11, 19)} UTC`,
  };
}

export function packageInstallSummary(input: unknown): {
  title: string;
  command: string;
  explanation: string;
  allowLabel: string;
  denyLabel: string;
  supported: boolean;
  manager: string;
  exception: ReleaseException | null;
} | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const request = input as Record<string, unknown>;
  const { manager, command, supported } = request;
  if (typeof command !== 'string' || typeof manager !== 'string' || typeof supported !== 'boolean')
    return null;
  const exception =
    !supported && manager === 'npm'
      ? releaseException(command, request.packages, request.minimumAgeDays)
      : null;
  if (exception !== null)
    return {
      manager,
      command,
      supported,
      exception,
      title: 'Install now?',
      explanation: `Skip the ${exception.days}-day wait for this installation only.`,
      allowLabel: 'Skip wait once',
      denyLabel: 'Cancel',
    };
  return {
    manager,
    command,
    supported,
    exception,
    title: supported ? `${manager} safety` : 'Install packages?',
    explanation: supported
      ? 'Wait until new versions are at least 3 days old. Your choice applies to this project.'
      : `Verity can't delay new versions for ${manager} here. Install anyway?`,
    allowLabel: supported ? 'Use 3-day delay' : 'Install anyway',
    denyLabel: supported ? 'No delay' : 'Cancel',
  };
}

export function packageInstallDecision(
  supported: boolean,
  choice: 'primary' | 'secondary',
): PermissionDecision {
  if (!supported && choice === 'secondary') return { behavior: 'deny' };
  return {
    behavior: 'allow',
    updatedInput: { action: choice === 'secondary' ? 'skip' : supported ? 'configure' : 'install' },
  };
}

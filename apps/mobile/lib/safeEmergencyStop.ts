// The words for a project's Secret Safe emergency stop (docs/adr/0038-device-signed-approvals.md).
import type { EmergencyStopState } from '@verity/mobile';

import { formatTurnTimestamp } from './time';

type Stopped = Extract<EmergencyStopState, { stopped: true }>;

/** Who and what the stop names, as this page knows them. */
export interface StopNames {
  viewerId: string | undefined;
  /** Display names by user ID; a person who left the project is unnamed. */
  person: (userId: string) => string | undefined;
  /** Secret names by ID, the project's own and those shared into it. */
  secret: (secretId: string) => string | undefined;
}

function time(stop: Stopped, now: Date): string {
  return formatTurnTimestamp(Date.parse(stop.since), now);
}

export function emergencyStopNotice(
  stop: Stopped,
  names: StopNames,
  now: Date = new Date(),
): { title: string; message: string } {
  if (stop.cause.kind === 'manual') {
    const { personId } = stop.cause;
    const who =
      personId === names.viewerId ? 'You' : (names.person(personId) ?? 'Someone with Manage');
    return {
      title: 'Secrets stopped',
      message: `${who} stopped all secrets of this project at ${time(stop, now)}. Agents get no secret until someone resumes them.`,
    };
  }
  const secret = names.secret(stop.cause.secretId) ?? 'a canary secret';
  return {
    title: 'Canary triggered',
    message: `At ${time(stop, now)} an agent tried to use ${secret}. Nobody needs this secret, so the Safe stopped all secrets of this project.`,
  };
}

/** What resuming asks first; a canary's stop asks to find out why before anything else. */
export function emergencyResumeMessage(stop: Stopped, names: Pick<StopNames, 'secret'>): string {
  if (stop.cause.kind === 'manual')
    return "Agents can use this project's secrets again. You confirm with Face ID.";
  const secret = names.secret(stop.cause.secretId) ?? 'the canary secret';
  return `Agents can use this project's secrets again. Find out first why an agent reached for ${secret}, and replace any secret it may have seen. You confirm with Face ID.`;
}

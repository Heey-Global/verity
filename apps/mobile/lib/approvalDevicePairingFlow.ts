// The two sides of adding an approval device (docs/adr/0038-device-signed-approvals.md)
// as the screens drive them: the relay is polled until the other device took its step,
// and a request that is gone or past its five minutes ends as expired.
import {
  DEVICE_PAIRING_MAX_SECONDS,
  VerityApiError,
  type DevicePairing,
  type DevicePairingAnswer,
  type RegisteredApprovalDevice,
  type VerityClient,
} from '@verity/mobile';

import {
  answerPairing,
  confirmingDigits,
  finishAddingThisDevice,
  revealThisDevice,
  startAddingThisDevice,
} from './approvalDevices';

export const PAIRING_POLL_MS = 1500;

/** Ends a wait the person left, such as a closed sheet. */
export class PairingAbortedError extends Error {
  constructor() {
    super('The request was closed.');
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new PairingAbortedError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new PairingAbortedError());
    };
    signal.addEventListener('abort', abort, { once: true });
  });

/**
 * Reads the request until `ready` holds. A request the relay no longer has was denied,
 * cancelled or expired; to the person all three mean the same: these numbers are over.
 * A failed read is retried, as the relay may just be briefly out of reach.
 *
 * The deadline is this device's own, from when it started waiting: it holds while the
 * relay is unreachable, and does not depend on this device's clock matching the Server's.
 */
export async function waitForPairing(
  client: VerityClient,
  id: string,
  ready: (pairing: DevicePairing) => boolean,
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<DevicePairing | 'expired'> {
  const deadline = now() + DEVICE_PAIRING_MAX_SECONDS * 1000;
  for (;;) {
    if (signal.aborted) throw new PairingAbortedError();
    try {
      const pairing = await client.safeSecrets.approvalDevices.pairings.get(id);
      if (ready(pairing)) return pairing;
    } catch (error) {
      if (error instanceof VerityApiError && error.status === 404) return 'expired';
      // Refused for good: retrying the same read cannot help.
      if (error instanceof VerityApiError && error.status >= 400 && error.status < 500) throw error;
    }
    if (now() >= deadline) return 'expired';
    await sleep(PAIRING_POLL_MS, signal);
  }
}

export interface AddThisDeviceSteps {
  /** The request is open; another device has not answered yet. */
  waiting: () => void;
  /** The digits this device shows until the other device confirmed. */
  digits: (digits: string) => void;
}

/**
 * The new device's side, from start to registration. Leaving it (the signal) or any
 * failure withdraws the request, so no other device is left asking about it.
 */
export async function addThisDevice(
  client: VerityClient,
  projectId: string,
  steps: AddThisDeviceSteps,
  signal: AbortSignal,
): Promise<RegisteredApprovalDevice | 'expired'> {
  const started = await startAddingThisDevice(client, projectId);
  const id = started.pairing.id;
  let finished = false;
  try {
    steps.waiting();
    const answered = await waitForPairing(client, id, (p) => p.state !== 'waiting', signal);
    if (answered === 'expired') return 'expired';
    const { digits } = await revealThisDevice(client, started, answered);
    steps.digits(digits);
    const approved = await waitForPairing(client, id, (p) => p.state === 'approved', signal);
    if (approved === 'expired') return 'expired';
    const device = await finishAddingThisDevice(client, projectId, started, approved);
    finished = true;
    return device;
  } finally {
    if (!finished)
      await client.safeSecrets.approvalDevices.pairings.cancel(id).catch(() => undefined);
  }
}

export interface PairingComparison {
  answer: DevicePairingAnswer;
  pairing: DevicePairing;
  digits: string;
}

/** The confirming device's side up to the digits: answer, then wait for the key. */
export async function answerAndCompare(
  client: VerityClient,
  projectId: string,
  pairingId: string,
  signal: AbortSignal,
): Promise<PairingComparison | 'expired'> {
  let answer: DevicePairingAnswer;
  try {
    answer = await answerPairing(client, projectId, pairingId);
  } catch (error) {
    if (error instanceof VerityApiError && error.status === 404) return 'expired';
    throw error;
  }
  const pairing = await waitForPairing(
    client,
    pairingId,
    (p) => p.state === 'revealed' || p.state === 'approved',
    signal,
  );
  if (pairing === 'expired') return 'expired';
  return { answer, pairing, digits: confirmingDigits(answer, pairing) };
}

/** Six digits as both screens show them: two groups of three. */
export function formatPairingDigits(digits: string): string {
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

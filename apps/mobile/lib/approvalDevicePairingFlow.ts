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
 * When a request this device takes part in is over, by this device's own clock. It holds
 * while the relay is unreachable, and does not depend on this clock matching the Server's.
 */
export function pairingDeadline(): number {
  return Date.now() + DEVICE_PAIRING_MAX_SECONDS * 1000;
}

/**
 * Reads the request until `ready` holds or `deadline` passed. A request the relay no
 * longer has was denied, cancelled or expired; to the person all three mean the same:
 * these numbers are over. Only a relay out of reach or failing is asked again; any other
 * error repeats on every read and is reported as it is.
 */
export async function waitForPairing(
  client: VerityClient,
  id: string,
  ready: (pairing: DevicePairing) => boolean,
  signal: AbortSignal,
  deadline: number,
): Promise<DevicePairing | 'expired'> {
  for (;;) {
    if (signal.aborted) throw new PairingAbortedError();
    let pairing: DevicePairing | undefined;
    try {
      pairing = await client.safeSecrets.approvalDevices.pairings.get(id);
    } catch (error) {
      if (error instanceof VerityApiError && error.status === 404) return 'expired';
      // `fetch` reports an unreachable relay as a TypeError; a reply it got is parsed
      // into a VerityApiError or fails its schema, and the latter would fail again.
      // Both devices read often; a relay that asks to slow down is still there.
      const transient =
        error instanceof VerityApiError
          ? error.status >= 500 || error.status === 408 || error.status === 429
          : error instanceof TypeError;
      if (!transient) throw error;
    }
    if (pairing !== undefined && ready(pairing)) return pairing;
    if (Date.now() >= deadline) return 'expired';
    await sleep(PAIRING_POLL_MS, signal);
  }
}

export interface AddThisDeviceSteps {
  /** The request is open; another device has not answered yet. */
  waiting: () => void;
  /** The digits this device shows until the other device confirmed. */
  digits: (digits: string) => void;
  /**
   * Registering failed after the other device approved, such as a cancelled biometric
   * check. Resolves true to try that last step again with the same approval, false to
   * give the request up.
   */
  retryFinish: (error: unknown) => Promise<boolean>;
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
  const deadline = pairingDeadline();
  const started = await startAddingThisDevice(client, projectId);
  const id = started.pairing.id;
  let finished = false;
  try {
    steps.waiting();
    const answered = await waitForPairing(
      client,
      id,
      (p) => p.state !== 'waiting',
      signal,
      deadline,
    );
    if (answered === 'expired') return 'expired';
    const { digits } = await revealThisDevice(client, started, answered);
    steps.digits(digits);
    const approved = await waitForPairing(
      client,
      id,
      (p) => p.state === 'approved',
      signal,
      deadline,
    );
    if (approved === 'expired') return 'expired';
    // The approval stays good for a while; comparing digits again would ask the other
    // device for the same confirmation it already gave.
    for (;;) {
      try {
        const device = await finishAddingThisDevice(client, projectId, started, approved);
        finished = true;
        return device;
      } catch (error) {
        // Not after a refusal, nor once the approval ran out: only new numbers help then.
        const refused =
          error instanceof VerityApiError && error.status >= 400 && error.status < 500;
        const current =
          approved.state === 'approved' &&
          Date.parse(approved.approval.statement.expiresAt) > Date.now();
        if (signal.aborted || refused || !current || !(await steps.retryFinish(error))) throw error;
      }
    }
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

/**
 * The confirming device's side up to the digits: answer, then wait for the key.
 * `answered` reports that the request is now this device's to confirm or deny: no other
 * device can answer it any more.
 */
export async function answerAndCompare(
  client: VerityClient,
  projectId: string,
  pairingId: string,
  signal: AbortSignal,
  answered: () => void = () => undefined,
): Promise<PairingComparison | 'expired'> {
  const deadline = pairingDeadline();
  let answer: DevicePairingAnswer;
  try {
    answer = await answerPairing(client, projectId, pairingId);
  } catch (error) {
    if (error instanceof VerityApiError && error.status === 404) return 'expired';
    throw error;
  }
  answered();
  const pairing = await waitForPairing(
    client,
    pairingId,
    (p) => p.state === 'revealed' || p.state === 'approved',
    signal,
    deadline,
  );
  if (pairing === 'expired') return 'expired';
  return { answer, pairing, digits: confirmingDigits(answer, pairing) };
}

/** Six digits as both screens show them: two groups of three. */
export function formatPairingDigits(digits: string): string {
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

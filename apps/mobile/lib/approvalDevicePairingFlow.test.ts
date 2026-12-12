import { VerityApiError, type DevicePairing, type VerityClient } from '@verity/mobile';

const mockStart = jest.fn();
const mockReveal = jest.fn();
const mockFinish = jest.fn();
const mockAnswer = jest.fn();
const mockDigits = jest.fn();
jest.mock('./approvalDevices', () => ({
  startAddingThisDevice: (...args: unknown[]) => mockStart(...args),
  revealThisDevice: (...args: unknown[]) => mockReveal(...args),
  finishAddingThisDevice: (...args: unknown[]) => mockFinish(...args),
  answerPairing: (...args: unknown[]) => mockAnswer(...args),
  confirmingDigits: (...args: unknown[]) => mockDigits(...args),
}));

import {
  addThisDevice,
  answerAndCompare,
  formatPairingDigits,
  PAIRING_POLL_MS,
  PairingAbortedError,
  pairingDeadline,
  waitForPairing,
} from './approvalDevicePairingFlow';

const NOW = Date.parse('2026-12-12T10:00:00Z');
const base = {
  id: 'p1',
  personId: 'holger',
  label: 'iPad',
  commitment: 'c'.repeat(64),
  expiresAt: new Date(NOW + 5 * 60_000).toISOString(),
};
const response = { keyId: 'k'.repeat(64), nonce: 'n' };
const reveal = { publicKey: 'pk', nonce: 'm' };
const waiting = { ...base, state: 'waiting' } as DevicePairing;
const answered = { ...base, state: 'answered', response } as DevicePairing;
const revealed = { ...base, state: 'revealed', response, reveal } as DevicePairing;
const approved = {
  ...base,
  state: 'approved',
  response,
  reveal,
  approval: { statement: { expiresAt: new Date(NOW + 4 * 60_000).toISOString() } },
} as DevicePairing;

/** A relay that answers each read with the next step, the last one repeatedly. */
function relay(steps: (DevicePairing | Error)[]) {
  const get = jest.fn(async () => {
    const step = steps.length > 1 ? steps.shift()! : steps[0]!;
    if (step instanceof Error) throw step;
    return step;
  });
  const cancel = jest.fn(async () => undefined);
  const client = {
    safeSecrets: { approvalDevices: { pairings: { get, cancel } } },
  } as unknown as VerityClient;
  return { client, get, cancel };
}

/** Runs `promise` while the poll timer fires, until it settles. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  const tracked = promise.finally(() => (done = true));
  tracked.catch(() => undefined);
  for (let i = 0; i < 50 && !done; i++) await jest.advanceTimersByTimeAsync(PAIRING_POLL_MS);
  return tracked;
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
});
afterEach(() => jest.useRealTimers());

describe('waiting for the other device', () => {
  const signal = () => new AbortController().signal;

  it('reads until the step arrived, through a relay that was briefly away or busy', async () => {
    const { client, get } = relay([
      waiting,
      new VerityApiError(503, 'away'),
      new VerityApiError(429, 'slow down'),
      answered,
    ]);
    await expect(
      settle(
        waitForPairing(client, 'p1', (p) => p.state !== 'waiting', signal(), pairingDeadline()),
      ),
    ).resolves.toBe(answered);
    expect(get).toHaveBeenCalledTimes(4);
  });

  // Denied, cancelled and expired requests are all gone from the relay.
  it('ends as expired when the relay no longer has the request', async () => {
    const { client } = relay([waiting, new VerityApiError(404, 'gone')]);
    await expect(
      settle(
        waitForPairing(client, 'p1', (p) => p.state !== 'waiting', signal(), pairingDeadline()),
      ),
    ).resolves.toBe('expired');
  });

  it('ends as expired after five minutes even if the relay still lists it', async () => {
    const { client } = relay([waiting]);
    await expectExpiredAfterFiveMinutes(client);
  });

  // Otherwise the sheet spins on "Waiting" and never offers new numbers.
  it('ends as expired after five minutes while the relay stays out of reach', async () => {
    const { client } = relay([new VerityApiError(503, 'away')]);
    await expectExpiredAfterFiveMinutes(client);
  });

  async function expectExpiredAfterFiveMinutes(client: VerityClient) {
    const result = waitForPairing(
      client,
      'p1',
      (p) => p.state !== 'waiting',
      signal(),
      pairingDeadline(),
    );
    for (let i = 0; i < 5 * 60_000; i += PAIRING_POLL_MS * 20)
      await jest.advanceTimersByTimeAsync(PAIRING_POLL_MS * 20);
    await expect(result).resolves.toBe('expired');
  }

  // A device whose clock runs ahead of the Server's would otherwise see every request
  // as expired the moment it starts.
  it("keeps waiting on a request whose expiry this device's clock has already passed", async () => {
    const skewed = { ...waiting, expiresAt: new Date(NOW - 60_000).toISOString() };
    const { client } = relay([skewed, answered]);
    await expect(
      settle(
        waitForPairing(client, 'p1', (p) => p.state !== 'waiting', signal(), pairingDeadline()),
      ),
    ).resolves.toBe(answered);
  });

  // A reply that cannot be read fails alike on every read; it is no expiry.
  it('reports an unreadable reply rather than waiting it out', async () => {
    const { client, get } = relay([new Error('unexpected reply')]);
    await expect(
      settle(waitForPairing(client, 'p1', () => true, signal(), pairingDeadline())),
    ).rejects.toThrow('unexpected reply');
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('stops at a refusal rather than asking again', async () => {
    const { client, get } = relay([new VerityApiError(403, 'not yours')]);
    await expect(
      settle(waitForPairing(client, 'p1', () => true, signal(), pairingDeadline())),
    ).rejects.toMatchObject({
      status: 403,
    });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('stops when the sheet closes', async () => {
    const { client } = relay([waiting]);
    const controller = new AbortController();
    const result = waitForPairing(client, 'p1', () => false, controller.signal, pairingDeadline());
    result.catch(() => undefined);
    await jest.advanceTimersByTimeAsync(PAIRING_POLL_MS / 2);
    controller.abort();
    await expect(result).rejects.toBeInstanceOf(PairingAbortedError);
  });
});

describe('adding this device', () => {
  const started = { pairing: waiting, reveal, label: 'iPad', personId: 'holger' };

  it('shows the digits once answered and registers after the approval', async () => {
    const { client, cancel } = relay([waiting, answered, revealed, approved]);
    mockStart.mockResolvedValue(started);
    mockReveal.mockResolvedValue({ pairing: revealed, digits: '482913' });
    mockFinish.mockResolvedValue({ keyId: 'new' });
    const steps = { waiting: jest.fn(), digits: jest.fn(), retryFinish: jest.fn() };
    await expect(
      settle(addThisDevice(client, 'shop', steps, new AbortController().signal)),
    ).resolves.toEqual({ keyId: 'new' });
    expect(steps.digits).toHaveBeenCalledWith('482913');
    expect(mockReveal).toHaveBeenCalledWith(client, started, answered);
    expect(mockFinish).toHaveBeenCalledWith(client, 'shop', started, approved);
    // A finished request is closed by the registration step itself.
    expect(cancel).not.toHaveBeenCalled();
  });

  // Otherwise the other devices keep asking about numbers nobody looks at.
  it('withdraws the request when it expires, fails or the sheet closes', async () => {
    mockStart.mockResolvedValue(started);
    const gone = relay([waiting, new VerityApiError(404, 'gone')]);
    await expect(
      settle(
        addThisDevice(
          gone.client,
          'shop',
          { waiting() {}, digits() {}, retryFinish: async () => false },
          new AbortController().signal,
        ),
      ),
    ).resolves.toBe('expired');
    expect(gone.cancel).toHaveBeenCalledWith('p1');

    const failing = relay([answered]);
    mockReveal.mockRejectedValueOnce(new Error('mismatch'));
    await expect(
      settle(
        addThisDevice(
          failing.client,
          'shop',
          { waiting() {}, digits() {}, retryFinish: async () => false },
          new AbortController().signal,
        ),
      ),
    ).rejects.toThrow('mismatch');
    expect(failing.cancel).toHaveBeenCalledWith('p1');

    const closed = relay([waiting]);
    const controller = new AbortController();
    const result = addThisDevice(
      closed.client,
      'shop',
      { waiting() {}, digits() {}, retryFinish: async () => false },
      controller.signal,
    );
    result.catch(() => undefined);
    await jest.advanceTimersByTimeAsync(PAIRING_POLL_MS);
    controller.abort();
    await expect(result).rejects.toBeInstanceOf(PairingAbortedError);
    expect(closed.cancel).toHaveBeenCalledWith('p1');
  });
});

// The sheet says "valid for 5 minutes" once, for the whole request.
it('gives the new device five minutes in all, not five per step', async () => {
  const started = { pairing: waiting, reveal, label: 'iPad', personId: 'holger' };
  mockStart.mockResolvedValue(started);
  mockReveal.mockResolvedValue({ pairing: revealed, digits: '482913' });
  const { client } = relay([waiting, answered, new TypeError('Network request failed')]);
  let outcome: unknown;
  void addThisDevice(
    client,
    'shop',
    {
      waiting() {
        // The first step takes most of the time.
        jest.setSystemTime(NOW + 4 * 60_000);
      },
      digits() {},
      retryFinish: async () => false,
    },
    new AbortController().signal,
  ).then((result) => (outcome = result));
  for (let i = 0; i < 60 && outcome === undefined; i++)
    await jest.advanceTimersByTimeAsync(PAIRING_POLL_MS * 4);
  expect(outcome).toBe('expired');
  expect(Date.now() - NOW).toBeLessThan(5 * 60_000 + 60_000);
});

// The other device already confirmed; asking it again would be for nothing.
it('retries only the registration after the other device approved', async () => {
  const started = { pairing: waiting, reveal, label: 'iPad', personId: 'holger' };
  mockStart.mockResolvedValue(started);
  mockReveal.mockResolvedValue({ pairing: revealed, digits: '482913' });
  mockFinish
    .mockRejectedValueOnce(new Error('Authentication was cancelled.'))
    .mockResolvedValueOnce({ keyId: 'new' });
  const { client, cancel } = relay([answered, approved]);
  const retryFinish = jest.fn(async () => true);
  await expect(
    settle(
      addThisDevice(
        client,
        'shop',
        { waiting() {}, digits() {}, retryFinish },
        new AbortController().signal,
      ),
    ),
  ).resolves.toEqual({ keyId: 'new' });
  expect(retryFinish).toHaveBeenCalledWith(new Error('Authentication was cancelled.'));
  expect(mockStart).toHaveBeenCalledTimes(1);
  expect(mockFinish).toHaveBeenCalledTimes(2);
  expect(cancel).not.toHaveBeenCalled();
});

// Repeating a step the Safe refused, or one whose approval ran out, cannot succeed.
it.each([
  ['a refusal', new VerityApiError(403, 'refused'), NOW],
  ['a request past its five minutes', new Error('Authentication was cancelled.'), NOW + 5 * 60_000],
])('offers no repeat of the registration after %s', async (_name, failure, now) => {
  const started = { pairing: waiting, reveal, label: 'iPad', personId: 'holger' };
  mockStart.mockResolvedValue(started);
  mockReveal.mockResolvedValue({ pairing: revealed, digits: '482913' });
  mockFinish.mockImplementationOnce(async () => {
    jest.setSystemTime(now);
    throw failure;
  });
  const { client, cancel } = relay([answered, approved]);
  const retryFinish = jest.fn(async () => true);
  await expect(
    settle(
      addThisDevice(
        client,
        'shop',
        { waiting() {}, digits() {}, retryFinish },
        new AbortController().signal,
      ),
    ),
  ).rejects.toBe(failure);
  expect(retryFinish).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledWith('p1');
});

describe('confirming another device', () => {
  it('shows digits only once the new device revealed its key', async () => {
    const { client } = relay([answered, answered, revealed]);
    const answer = { pairingId: 'p1', response };
    mockAnswer.mockResolvedValue(answer);
    mockDigits.mockReturnValue('482913');
    const onAnswered = jest.fn();
    await expect(
      settle(answerAndCompare(client, 'shop', 'p1', new AbortController().signal, onAnswered)),
    ).resolves.toEqual({ answer, pairing: revealed, digits: '482913' });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(mockDigits).toHaveBeenCalledWith(answer, revealed);
  });

  it('reports a request that is gone before the answer as expired', async () => {
    const { client } = relay([waiting]);
    mockAnswer.mockRejectedValue(new VerityApiError(404, 'gone'));
    await expect(
      answerAndCompare(client, 'shop', 'p1', new AbortController().signal),
    ).resolves.toBe('expired');
  });
});

it('groups the digits in threes', () => {
  expect(formatPairingDigits('482913')).toBe('482 913');
});

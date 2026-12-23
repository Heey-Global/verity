import {
  beginSessionSwitch,
  beginSwitchTransportRequest,
  exportSessionSwitchTimings,
} from '@verity/mobile';

const mockSocketListener = jest.fn();
const mockOpenWebSocket = jest.fn().mockResolvedValue('socket-1');
const mockAddSocketListener = jest.fn(
  (_event: string, listener: (event: { id: string; type: string; code?: number }) => void) => {
    mockSocketListener.mockImplementation(listener);
    return { remove: jest.fn() };
  },
);
const mockRequest = jest.fn();
const mockRequestV2 = jest.fn();
const mockRequestV3 = jest.fn();
const mockPrepareRequestV3 = jest.fn();
const mockCancelRequestV3 = jest.fn();
let mockRequestV3Enabled = false;
let mockV3CancellationEnabled = true;
let mockRequestV2Enabled = false;
let mockTransportLanesEnabled = false;
let mockNativeTimings: (() => unknown) | undefined;
const mockUpload = jest.fn();
const mockDownload = jest.fn();
const mockCancelRequest = jest.fn();
const mockRemoteAvailable = jest.fn();
const mockRemotePort = jest.fn();
const mockRemoteFailure = jest.fn();
const mockReportDirectFailure = jest.fn();
const mockReportDirectSuccess = jest.fn();
const mockDirectVerdict = jest.fn();
const mockRecheckDirect = jest.fn();
const mockDirectRefusal = jest.fn();
const mockDirectKnownReachable = jest.fn();
const mockRecoverRemoteRead = jest.fn();

jest.mock('./remoteControlTransport', () => ({
  remoteControlAvailableForUrl: (...args: unknown[]) => mockRemoteAvailable(...args),
  remoteControlPortForUrl: (...args: unknown[]) => mockRemotePort(...args),
  remoteControlFailureForUrl: (...args: unknown[]) => mockRemoteFailure(...args),
  reportDirectRouteSuccess: (...args: unknown[]) => mockReportDirectSuccess(...args),
  reportDirectRouteFailure: (...args: unknown[]) => mockReportDirectFailure(...args),
  pendingDirectVerdict: (...args: unknown[]) => mockDirectVerdict(...args),
  recheckDirectRoute: (...args: unknown[]) => mockRecheckDirect(...args),
  lastDirectRefusal: (...args: unknown[]) => mockDirectRefusal(...args),
  directRouteKnownReachable: (...args: unknown[]) => mockDirectKnownReachable(...args),
  recoverRemoteControlRead: (...args: unknown[]) => mockRecoverRemoteRead(...args),
}));

jest.mock('expo-modules-core', () => ({
  requireNativeModule: () => ({
    request: mockRequest,
    get requestV3() {
      return mockRequestV3Enabled ? mockRequestV3 : undefined;
    },
    get prepareRequestV3() {
      return mockRequestV3Enabled ? mockPrepareRequestV3 : undefined;
    },
    get cancelRequestV3() {
      return mockRequestV3Enabled && mockV3CancellationEnabled ? mockCancelRequestV3 : undefined;
    },
    get supportsTransportLanes() {
      return mockTransportLanesEnabled ? () => true : undefined;
    },
    get exportTransportTimings() {
      return mockNativeTimings;
    },
    get requestV2() {
      return mockRequestV2Enabled ? mockRequestV2 : undefined;
    },
    upload: mockUpload,
    download: mockDownload,
    cancelRequest: mockCancelRequest,
    verifyIdentity: jest.fn(),
    openWebSocket: mockOpenWebSocket,
    closeWebSocket: jest.fn(),
    addListener: mockAddSocketListener,
  }),
}));

Object.defineProperty(globalThis, 'Response', {
  configurable: true,
  value: class TestResponse {
    constructor(
      readonly body: BodyInit | null,
      readonly init: ResponseInit,
    ) {}

    get status(): number {
      return this.init.status ?? 200;
    }
  },
});
Object.defineProperty(globalThis, 'Headers', {
  configurable: true,
  value: class TestHeaders {
    constructor(private readonly values: Record<string, string> = {}) {}
    entries(): IterableIterator<[string, string]> {
      return new Map(Object.entries(this.values)).entries();
    }
  },
});
Object.defineProperty(globalThis, 'fetch', {
  configurable: true,
  value: jest.fn(),
});

import {
  createPinnedFetch,
  downloadPinnedFile,
  createPinnedWebSocket,
  exportPinnedTransportTimings,
} from './pinnedTransport';

describe('pinned native file transport', () => {
  it('admits two direct background reads, preserves FIFO, and lets interactive reads bypass', async () => {
    const completions: Array<() => void> = [];
    mockRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          completions.push(() => resolve({ status: 200, headers: {}, bodyText: '' }));
        }),
    );
    const fetch = createPinnedFetch('pin');
    const requests = [1, 2, 3, 4].map((id) => fetch(`https://gate.test/${id}`));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const interactive = fetch('https://gate.test/events', {
      transportLane: 'interactive',
    } as RequestInit);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockRequest.mock.calls.map((call: unknown[]) => call[1])).toEqual([
      'https://gate.test/1',
      'https://gate.test/2',
      'https://gate.test/events',
    ]);
    completions[0]!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockRequest.mock.calls[3]![1]).toBe('https://gate.test/3');
    completions[1]!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockRequest.mock.calls[4]![1]).toBe('https://gate.test/4');
    for (const finish of completions.slice(2)) finish();
    await Promise.all([...requests, interactive]);
  });

  it('removes aborted queued reads and shares admission with downloads', async () => {
    const completions: Array<() => void> = [];
    mockRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          completions.push(() => resolve({ status: 200, headers: {}, bodyText: '' }));
        }),
    );
    mockDownload.mockResolvedValue({ status: 200, uri: 'file:///saved' });
    const fetch = createPinnedFetch('pin');
    const first = fetch('https://abort-gate.test/1');
    const second = fetch('https://abort-gate.test/2');
    const controller = new AbortController();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const queued = fetch('https://abort-gate.test/3', { signal: controller.signal });
    const rejected = expect(queued).rejects.toHaveProperty('name', 'AbortError');
    const download = downloadPinnedFile({
      url: 'https://abort-gate.test/file',
      destination: 'file:///saved',
      tlsPin: 'pin',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockDownload).not.toHaveBeenCalled();
    controller.abort();
    await rejected;
    completions[0]!();
    await expect(download).resolves.toBe('file:///saved');
    expect(mockRequest).toHaveBeenCalledTimes(2);
    completions[1]!();
    await Promise.all([first, second]);
  });

  it('lets an urgent download, or one promoted while waiting, jump the lane queue', async () => {
    // First come, first served would leave the picture on screen waiting behind
    // every chat image and history read that happened to queue before it.
    const completions: Array<() => void> = [];
    mockRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          completions.push(() => resolve({ status: 200, headers: {}, bodyText: '' }));
        }),
    );
    const order: string[] = [];
    mockDownload.mockImplementation(async (url: string) => {
      order.push(url);
      return { status: 200, uri: 'file:///saved' };
    });
    const fetch = createPinnedFetch('pin');
    const busy = [fetch('https://urgent-gate.test/1'), fetch('https://urgent-gate.test/2')];
    await new Promise((resolve) => setTimeout(resolve, 0));
    const later = { urgent: false } as { urgent: boolean; promote?: () => void };
    const downloads = [
      downloadPinnedFile({
        url: 'https://urgent-gate.test/queued',
        destination: 'file:///a',
        tlsPin: 'pin',
      }),
      downloadPinnedFile({
        url: 'https://urgent-gate.test/promoted',
        destination: 'file:///b',
        tlsPin: 'pin',
        priority: later,
      }),
      downloadPinnedFile({
        url: 'https://urgent-gate.test/urgent',
        destination: 'file:///c',
        tlsPin: 'pin',
        priority: { urgent: true },
      }),
    ];
    await new Promise((resolve) => setTimeout(resolve, 0));
    later.promote!();
    completions[0]!();
    completions[1]!();
    await Promise.all([...busy, ...downloads]);
    expect(order).toEqual([
      'https://urgent-gate.test/promoted',
      'https://urgent-gate.test/urgent',
      'https://urgent-gate.test/queued',
    ]);
  });

  it('keeps host queues independent and releases admission after native failure', async () => {
    const finish: Array<(failed?: boolean) => void> = [];
    mockRequest.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          finish.push((failed) =>
            failed
              ? reject(new Error('failed read'))
              : resolve({ status: 200, headers: {}, bodyText: '' }),
          );
        }),
    );
    const fetch = createPinnedFetch('pin');
    const failed = fetch('https://release-gate.test/1');
    const failure = expect(failed).rejects.toHaveProperty('name', 'VerityConnectionError');
    const second = fetch('https://release-gate.test/2');
    const queued = fetch('https://release-gate.test/3');
    const other = fetch('https://other-gate.test/1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockRequest).toHaveBeenCalledTimes(3);
    finish[0]!(true);
    await failure;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockRequest.mock.calls[3]![1]).toBe('https://release-gate.test/3');
    for (const complete of finish.slice(1)) complete();
    await Promise.all([second, queued, other]);
  });

  it('sends lane metadata only to native builds that strip it before networking', async () => {
    mockRequest.mockResolvedValue({ status: 200, headers: {}, bodyText: '' });
    const fetch = createPinnedFetch('pin');
    await fetch('https://lane-capability.test/events', {
      transportLane: 'interactive',
    } as RequestInit);
    expect(mockRequest.mock.calls[0]![3]).not.toHaveProperty('x-verity-transport-lane');
    mockTransportLanesEnabled = true;
    await fetch('https://lane-capability.test/events', {
      transportLane: 'interactive',
    } as RequestInit);
    expect(mockRequest.mock.calls[1]![3]).toHaveProperty('x-verity-transport-lane', 'interactive');
    await fetch('https://lane-capability.test/branches');
    expect(mockRequest.mock.calls[2]![3]).toHaveProperty('x-verity-transport-lane', 'background');
  });

  beforeEach(() => {
    mockRequestV3Enabled = false;
    mockV3CancellationEnabled = true;
    mockRequestV3.mockReset();
    mockPrepareRequestV3.mockReset().mockReturnValue(true);
    mockCancelRequestV3.mockReset();
    mockRequest.mockReset();
    mockRequestV2.mockReset();
    mockRequestV2Enabled = false;
    mockTransportLanesEnabled = false;
    mockUpload.mockReset();
    mockDownload.mockReset();
    mockCancelRequest.mockReset();
    mockRemoteAvailable.mockReset().mockReturnValue(true);
    mockRemotePort.mockReset();
    mockRemoteFailure.mockReset().mockReturnValue(null);
    mockReportDirectFailure.mockReset();
    mockDirectVerdict.mockReset().mockReturnValue(null);
    mockRecheckDirect.mockReset().mockReturnValue(null);
    mockDirectRefusal.mockReset().mockReturnValue(null);
    mockDirectKnownReachable.mockReset().mockReturnValue(false);
    mockRecoverRemoteRead.mockReset().mockResolvedValue(0);
    mockReportDirectSuccess.mockReset();
  });

  it.each(['/sessions/s', '/sessions/s/events?after=1', '/sessions/s/history/v1?limit=150'])(
    'uses reserved native queue admission for interactive GET %s',
    async (path) => {
      mockRequestV3Enabled = true;
      mockRequestV3.mockResolvedValue({ status: 200, headers: {}, bodyText: '{}' });
      await createPinnedFetch('pin')(`https://core.example${path}`, {
        transportLane: 'interactive',
      } as RequestInit);
      const id = mockRequestV3.mock.calls[0]![0];
      expect(mockPrepareRequestV3).toHaveBeenCalledWith(id);
      expect(mockPrepareRequestV3.mock.invocationCallOrder[0]).toBeLessThan(
        mockRequestV3.mock.invocationCallOrder[0]!,
      );
      expect(mockRequest).not.toHaveBeenCalled();
      expect(mockRequestV2).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['/sessions/s', { transportLane: 'background' }],
    ['/sessions/s/activity', { transportLane: 'interactive' }],
    ['/models', { transportLane: 'interactive' }],
    ['/sessions/s', { transportLane: 'interactive', method: 'POST', body: '{}' }],
  ])('keeps non-opening requests on the compatible path: %s %j', async (path, init) => {
    mockRequestV3Enabled = true;
    mockRequestV2Enabled = true;
    mockRequestV2.mockResolvedValue({ status: 200, headers: {}, bodyText: '{}' });
    await createPinnedFetch('pin')(`https://core.example${path}`, init as RequestInit);
    expect(mockRequestV2).toHaveBeenCalledTimes(1);
    expect(mockPrepareRequestV3).not.toHaveBeenCalled();
    expect(mockRequestV3).not.toHaveBeenCalled();
  });

  it('requires the complete queue/cancellation capability and preserves old native builds', async () => {
    mockRequestV3Enabled = true;
    mockV3CancellationEnabled = false;
    mockRequestV2Enabled = true;
    mockRequestV2.mockResolvedValue({ status: 200, headers: {}, bodyText: '{}' });
    await createPinnedFetch('pin')('https://core.example/sessions/s', {
      transportLane: 'interactive',
    } as RequestInit);
    expect(mockRequestV2).toHaveBeenCalledTimes(1);
    expect(mockRequestV3).not.toHaveBeenCalled();
  });

  it.each(['async', 'sync', 'reservation'])(
    'does not replay a failed queued request via V2: %s',
    async (failure) => {
      mockRequestV3Enabled = true;
      mockRequestV2Enabled = true;
      if (failure === 'reservation') mockPrepareRequestV3.mockReturnValue(false);
      else
        mockRequestV3.mockImplementation(() => {
          if (failure === 'sync') throw new Error('queue failed');
          return Promise.reject(new Error('queue failed'));
        });
      await expect(
        createPinnedFetch('pin')('https://core.example/sessions/s', {
          transportLane: 'interactive',
        } as RequestInit),
      ).rejects.toThrow();
      expect(mockRequestV3).toHaveBeenCalledTimes(failure === 'reservation' ? 0 : 1);
      expect(mockRequestV2).not.toHaveBeenCalled();
      expect(mockRequest).not.toHaveBeenCalled();
      expect(mockCancelRequestV3).toHaveBeenCalledTimes(failure === 'reservation' ? 0 : 1);
    },
  );

  it('cancels the reserved request synchronously while queued and never sends a pre-aborted request', async () => {
    mockRequestV3Enabled = true;
    const controller = new AbortController();
    const init = { transportLane: 'interactive', signal: controller.signal } as RequestInit;
    let reject!: (error: Error) => void;
    mockRequestV3.mockImplementation(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    const pending = createPinnedFetch('pin')('https://core.example/sessions/s', init);
    await Promise.resolve();
    expect(mockRequestV3).toHaveBeenCalledTimes(1);
    controller.abort();
    expect(mockCancelRequestV3).toHaveBeenCalledWith(mockRequestV3.mock.calls[0]![0]);
    expect(mockCancelRequest).not.toHaveBeenCalled();
    reject(new Error('cancelled'));
    await expect(pending).rejects.toThrow();
    mockPrepareRequestV3.mockClear();
    await expect(
      createPinnedFetch('pin')('https://core.example/sessions/s', init),
    ).rejects.toThrow();
    expect(mockPrepareRequestV3).not.toHaveBeenCalled();
  });

  it('discards a queued success delivered after the screen aborts', async () => {
    mockRequestV3Enabled = true;
    const controller = new AbortController();
    let resolve!: (value: unknown) => void;
    mockRequestV3.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = createPinnedFetch('pin')('https://core.example/sessions/s', {
      transportLane: 'interactive',
      signal: controller.signal,
    } as RequestInit);
    await Promise.resolve();
    controller.abort();
    resolve({ status: 200, headers: {}, bodyText: '{}' });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockRequestV3).toHaveBeenCalledTimes(1);
  });

  // Sharing-only pairings must not fabricate a failed Uplink leg.
  it('uses only direct Core when Remote Control is disabled', async () => {
    mockRemoteAvailable.mockReturnValue(false);
    mockRemoteFailure.mockReturnValue('routing (no remote descriptor saved)');
    mockRequest.mockRejectedValue(new Error('Core unavailable'));
    await expect(createPinnedFetch('pin', true)('https://core.example/api')).rejects.toThrow(
      'Direct Core request failed:',
    );
    expect(mockRemotePort).not.toHaveBeenCalled();
    expect(mockRemoteFailure).not.toHaveBeenCalled();
    expect(mockDirectVerdict).not.toHaveBeenCalled();
  });

  it('streams a file-backed Blob through the native upload API', async () => {
    mockUpload.mockResolvedValue({ status: 201, headers: {}, bodyBase64: 'e30=' });
    const body = { uri: 'file:///tmp/large.mov' } as unknown as BodyInit;

    const response = await createPinnedFetch(`sha256-${'a'.repeat(43)}`)(
      'https://192.0.2.1/upload',
      { method: 'POST', body },
    );

    expect(response.status).toBe(201);
    expect(mockUpload).toHaveBeenCalledWith(
      expect.any(String),
      'https://192.0.2.1/upload',
      'POST',
      {},
      'file:///tmp/large.mov',
      `sha256-${'a'.repeat(43)}`,
      0,
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('cancels the native request when the fetch signal aborts', async () => {
    mockRequest.mockImplementation(() => new Promise(() => undefined));
    const controller = new AbortController();
    const pending = createPinnedFetch(`sha256-${'a'.repeat(43)}`)('https://192.0.2.1/status', {
      signal: controller.signal,
    });
    await Promise.resolve();
    controller.abort();
    expect(mockCancelRequest).toHaveBeenCalledWith(expect.any(String));
    void pending.catch(() => undefined);
  });

  it('sends a normal request through the shared remote proxy while retaining its pin', async () => {
    mockRemotePort.mockResolvedValue(4_321);
    mockRequest.mockResolvedValue({ status: 200, headers: {}, bodyBase64: 'e30=' });

    await createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://192.0.2.1/status');

    expect(mockRemotePort).toHaveBeenCalledWith('https://192.0.2.1/status', true, undefined);
    expect(mockRequest).toHaveBeenCalledWith(
      expect.any(String),
      'https://192.0.2.1/status',
      'GET',
      {},
      null,
      `sha256-${'a'.repeat(43)}`,
      4_321,
    );
  });

  it('retries a failed remote read directly with the same paired pin', async () => {
    const pin = `sha256-${'a'.repeat(43)}`;
    mockRemotePort.mockResolvedValue(4_321);
    mockRequest
      .mockRejectedValueOnce(new Error('Pinned TLS transport failed'))
      .mockResolvedValueOnce({ status: 200, headers: {}, bodyBase64: 'e30=' });

    await expect(
      createPinnedFetch(pin, true)('https://verity.example/sessions'),
    ).resolves.toMatchObject({
      status: 200,
    });
    expect(mockRequest).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      'https://verity.example/sessions',
      'GET',
      {},
      null,
      pin,
      0,
    );
    expect(mockRequest.mock.calls[1]?.[0]).toBe(mockRequest.mock.calls[0]?.[0]);
    expect(mockReportDirectSuccess).toHaveBeenCalledWith('https://verity.example/sessions');
  });

  it('retries a read on the fresh attachment that replaced a stalled one', async () => {
    const pin = `sha256-${'a'.repeat(43)}`;
    mockRemotePort.mockResolvedValue(4_321);
    // The old attachment went dead; recovery attached again on another port.
    mockRecoverRemoteRead.mockResolvedValue(4_999);
    mockRequest
      .mockRejectedValueOnce(new Error('Pinned TLS transport failed [NO_AUTH_CHALLENGE]'))
      .mockResolvedValueOnce({ status: 200, headers: {}, bodyBase64: 'e30=' });

    await expect(
      createPinnedFetch(pin, true)('https://verity.example/sessions'),
    ).resolves.toMatchObject({ status: 200 });
    expect(mockRequest).toHaveBeenNthCalledWith(
      2,
      mockRequest.mock.calls[0]?.[0],
      'https://verity.example/sessions',
      'GET',
      {},
      null,
      pin,
      4_999,
    );
  });

  it('retries a TLS-stalled remote read through a recovered tunnel', async () => {
    const pin = `sha256-${'a'.repeat(43)}`;
    mockRemotePort.mockResolvedValue(4_321);
    mockRecoverRemoteRead.mockResolvedValue(4_321);
    mockRequest
      .mockRejectedValueOnce(new Error('Pinned TLS transport failed [NO_AUTH_CHALLENGE]'))
      .mockResolvedValueOnce({ status: 200, headers: {}, bodyBase64: 'e30=' });

    await expect(
      createPinnedFetch(pin, true)('https://verity.example/sessions'),
    ).resolves.toMatchObject({ status: 200 });
    expect(mockRecoverRemoteRead).toHaveBeenCalledWith('https://verity.example/sessions', 4_321);
    expect(mockRequest).toHaveBeenNthCalledWith(
      2,
      mockRequest.mock.calls[0]?.[0],
      'https://verity.example/sessions',
      'GET',
      {},
      null,
      pin,
      4_321,
    );
    expect(mockReportDirectSuccess).not.toHaveBeenCalled();
  });

  it('does not retry a remote read cancelled during proxy recovery', async () => {
    const controller = new AbortController();
    let finishRecovery!: (port: number) => void;
    mockRemotePort.mockResolvedValue(4_321);
    mockRequest.mockRejectedValueOnce(new Error('Pinned TLS transport failed [NO_AUTH_CHALLENGE]'));
    mockRecoverRemoteRead.mockReturnValue(
      new Promise<number>((resolve) => {
        finishRecovery = resolve;
      }),
    );
    const pending = createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)(
      'https://verity.example/sessions',
      { signal: controller.signal },
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(mockRecoverRemoteRead).toHaveBeenCalledTimes(1);
    controller.abort();
    finishRecovery(4_321);

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('retains a cold route verdict that clears while a background read waits for admission', async () => {
    const occupied: Array<() => void> = [];
    let cancelRead!: () => void;
    let finishProbe!: (outcome: string) => void;
    const probe = new Promise<string>((resolve) => {
      finishProbe = resolve;
    });
    mockRemotePort.mockResolvedValueOnce(0).mockResolvedValueOnce(4321);
    mockDirectVerdict.mockReturnValue(probe);
    mockRequest.mockImplementation(
      (
        _id: string,
        url: string,
        _method: string,
        _headers: unknown,
        _body: unknown,
        _pin: string,
        port: number,
      ) => {
        if (url.endsWith('/occupied'))
          return new Promise((resolve) => {
            occupied.push(() => resolve({ status: 200, headers: {}, bodyText: '' }));
          });
        if (port > 0) return Promise.resolve({ status: 200, headers: {}, bodyText: '' });
        return new Promise((_resolve, reject) => {
          cancelRead = () =>
            reject(new Error('Pinned TLS transport failed [NSURLErrorDomain:-1003]'));
        });
      },
    );
    mockCancelRequest.mockImplementation(() => {
      cancelRead();
      return Promise.resolve();
    });
    const direct = createPinnedFetch('pin');
    const first = direct('https://cold-queue.test/occupied');
    const second = direct('https://cold-queue.test/occupied');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const queued = createPinnedFetch('pin', true)('https://cold-queue.test/branches');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockRequest).toHaveBeenCalledTimes(2);
    finishProbe('dead');
    mockDirectVerdict.mockReturnValue(null);
    occupied[0]!();
    await expect(queued).resolves.toMatchObject({ status: 200 });
    expect(mockCancelRequest).not.toHaveBeenCalled();
    expect(mockRequest.mock.calls[2]![6]).toBe(4321);
    occupied[1]!();
    await Promise.all([first, second]);
  });

  it('releases direct admission while recovered Uplink reads remain pending', async () => {
    mockDirectVerdict.mockReturnValue(Promise.resolve('unknown'));
    mockRemotePort.mockResolvedValueOnce(0).mockResolvedValueOnce(0).mockResolvedValue(4321);
    const completions: Array<() => void> = [];
    mockRequest.mockImplementation(
      (
        _id: string,
        url: string,
        _method: string,
        _headers: unknown,
        _body: unknown,
        _pin: string,
        port: number,
      ) => {
        if (url.includes('/recover') && port === 0)
          return Promise.reject(new Error('direct failed'));
        return new Promise((resolve) =>
          completions.push(() => resolve({ status: 200, headers: {}, bodyText: '' })),
        );
      },
    );
    const remote = createPinnedFetch('pin', true);
    const recovering = [
      remote('https://release.test/recover1'),
      remote('https://release.test/recover2'),
    ];
    await new Promise((resolve) => setTimeout(resolve, 0));
    const direct = createPinnedFetch('pin')('https://release.test/direct');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      mockRequest.mock.calls.some((call: unknown[]) => call[1] === 'https://release.test/direct'),
    ).toBe(true);
    completions.forEach((finish) => finish());
    await Promise.all([...recovering, direct]);
  });

  it('recovers a read that the untested direct route lost through Uplink', async () => {
    mockDirectVerdict.mockReturnValue(Promise.resolve('unknown'));
    const pin = `sha256-${'a'.repeat(43)}`;
    mockRemotePort.mockResolvedValueOnce(0).mockResolvedValueOnce(4_321);
    mockRequest
      .mockRejectedValueOnce(new Error('Pinned TLS transport failed [NSURLErrorDomain:-1003]'))
      .mockResolvedValueOnce({ status: 200, headers: {}, bodyBase64: 'e30=' });

    await expect(
      createPinnedFetch(pin, true)('https://verity.example/sessions'),
    ).resolves.toMatchObject({ status: 200 });
    // Without the recovery the first read after leaving the VPN fails on screen
    // and only its retry reaches Uplink.
    expect(mockReportDirectFailure).toHaveBeenCalledWith('https://verity.example/sessions');
    expect(mockRequest).toHaveBeenNthCalledWith(
      2,
      mockRequest.mock.calls[0]?.[0],
      'https://verity.example/sessions',
      'GET',
      {},
      null,
      pin,
      4_321,
    );
    expect(mockReportDirectSuccess).not.toHaveBeenCalled();
  });

  it('reports both routes when the Uplink recovery of a direct read also fails', async () => {
    mockDirectVerdict.mockReturnValue(Promise.resolve('unknown'));
    mockRemotePort.mockResolvedValueOnce(0).mockResolvedValueOnce(4_321);
    mockRequest.mockRejectedValue(
      new Error('Pinned TLS transport failed [NSURLErrorDomain:-1003:NO_AUTH_CHALLENGE]'),
    );

    await expect(
      createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://verity.example/sessions'),
    ).rejects.toMatchObject({
      name: 'VerityConnectionError',
      message:
        'Direct and Uplink Core requests failed: Pinned TLS transport failed [NSURLErrorDomain:-1003:NO_AUTH_CHALLENGE]; Uplink: Pinned TLS transport failed [NSURLErrorDomain:-1003:NO_AUTH_CHALLENGE]',
    });
    expect(mockRequest).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['dead', 0],
    // A probe timeout is not a verdict; the read gets a bounded grace period.
    ['unknown', 4_000],
  ])('cancels a stalled direct read once the route probe says %s', async (outcome, delayMs) => {
    jest.useFakeTimers();
    try {
      const pin = `sha256-${'a'.repeat(43)}`;
      let resolveVerdict!: (verdict: string) => void;
      mockDirectVerdict.mockReturnValue(
        new Promise<string>((resolve) => {
          resolveVerdict = resolve;
        }),
      );
      let failDirect!: (error: Error) => void;
      mockRequest
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              failDirect = reject;
            }),
        )
        .mockResolvedValueOnce({ status: 200, headers: {}, bodyBase64: 'e30=' });
      mockCancelRequest.mockImplementation(async () => {
        failDirect(new Error('Pinned TLS transport failed [NSURLErrorDomain:-999]'));
      });
      mockRemotePort.mockResolvedValueOnce(0).mockResolvedValueOnce(4_321);

      const pending = createPinnedFetch(pin, true)('https://verity.example/sessions');
      await jest.advanceTimersByTimeAsync(0);
      // Off the VPN a blackholed private address would otherwise hold this read
      // for the whole request timeout before Uplink gets its turn.
      resolveVerdict(outcome);
      await jest.advanceTimersByTimeAsync(Math.max(0, delayMs - 1));
      expect(mockCancelRequest).toHaveBeenCalledTimes(delayMs === 0 ? 1 : 0);
      await jest.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toMatchObject({ status: 200 });
      expect(mockCancelRequest).toHaveBeenCalledWith(mockRequest.mock.calls[0]?.[0]);
      expect(mockRequest).toHaveBeenNthCalledWith(
        2,
        mockRequest.mock.calls[0]?.[0],
        'https://verity.example/sessions',
        'GET',
        {},
        null,
        pin,
        4_321,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('surfaces an abort that arrives during the Uplink recovery request', async () => {
    mockDirectVerdict.mockReturnValue(Promise.resolve('unknown'));
    const controller = new AbortController();
    mockRemotePort.mockResolvedValueOnce(0).mockResolvedValueOnce(4_321);
    mockRequest
      .mockRejectedValueOnce(new Error('Pinned TLS transport failed [NSURLErrorDomain:-1003]'))
      .mockImplementationOnce(async () => {
        controller.abort();
        throw new Error('private native text');
      });

    await expect(
      createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://verity.example/sessions', {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('surfaces an abort that arrives while Uplink admission runs', async () => {
    mockDirectVerdict.mockReturnValue(Promise.resolve('unknown'));
    const controller = new AbortController();
    mockRemotePort.mockResolvedValueOnce(0).mockImplementationOnce(async () => {
      controller.abort();
      return 4_321;
    });
    mockRequest.mockRejectedValue(
      new Error('Pinned TLS transport failed [NSURLErrorDomain:-1003]'),
    );

    // A cancelled read must not come back as a connection error on screen.
    await expect(
      createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://verity.example/sessions', {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('reports the direct failure when Uplink admission itself rejects', async () => {
    mockDirectVerdict.mockReturnValue(Promise.resolve('unknown'));
    mockRemotePort.mockResolvedValueOnce(0).mockRejectedValueOnce(new Error('admission crashed'));
    mockRequest.mockRejectedValue(
      new Error('Pinned TLS transport failed [NSURLErrorDomain:-1003:NO_AUTH_CHALLENGE]'),
    );

    await expect(
      createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://verity.example/sessions'),
    ).rejects.toMatchObject({
      name: 'VerityConnectionError',
      message:
        'Direct Core request failed: Pinned TLS transport failed [NSURLErrorDomain:-1003:NO_AUTH_CHALLENGE]',
    });
  });

  it('fails a read the known-good direct route lost without an Uplink detour', async () => {
    mockRemotePort.mockResolvedValue(0);
    mockRequest.mockRejectedValue(
      new Error('Pinned TLS transport failed [NSURLErrorDomain:-1004:NO_AUTH_CHALLENGE]'),
    );

    // A Core restart on a reachable route must surface at once, not after a
    // full admission, attachment and probe.
    await expect(
      createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://verity.example/sessions'),
    ).rejects.toMatchObject({
      name: 'VerityConnectionError',
      message:
        'Direct Core request failed: Pinned TLS transport failed [NSURLErrorDomain:-1004:NO_AUTH_CHALLENGE]',
    });
    expect(mockRemotePort).toHaveBeenCalledTimes(1);
    expect(mockReportDirectFailure).toHaveBeenCalledWith('https://verity.example/sessions');
  });

  it('rechecks a remembered direct route that stops answering and recovers the read through Uplink', async () => {
    jest.useFakeTimers();
    try {
      const pin = `sha256-${'a'.repeat(43)}`;
      // Route remembered as reachable: no pending cold-start verdict.
      mockRemotePort.mockResolvedValueOnce(0).mockResolvedValueOnce(4_321);
      mockRecheckDirect.mockReturnValue(Promise.resolve('dead'));
      let failDirect!: (error: Error) => void;
      mockRequest
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              failDirect = reject;
            }),
        )
        .mockResolvedValueOnce({ status: 200, headers: {}, bodyBase64: 'e30=' });
      mockCancelRequest.mockImplementation(async () => {
        failDirect(new Error('Pinned TLS transport failed [NSURLErrorDomain:-999]'));
      });
      const pending = createPinnedFetch(pin, true)('https://verity.example/projects/p');
      await jest.advanceTimersByTimeAsync(4_999);
      // Before the recheck the remembered route is trusted as before.
      expect(mockRecheckDirect).not.toHaveBeenCalled();
      expect(mockCancelRequest).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      // Without the recheck this read waits out the 60 s native timeout after
      // the VPN went away, and the screen behind it shows only a spinner.
      await expect(pending).resolves.toMatchObject({ status: 200 });
      expect(mockRecheckDirect).toHaveBeenCalledWith('https://verity.example/projects/p');
      expect(mockReportDirectFailure).toHaveBeenCalledWith('https://verity.example/projects/p');
      expect(mockRequest.mock.calls[1]?.[6]).toBe(4_321);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a slow read on a remembered direct route that the recheck finds reachable', async () => {
    jest.useFakeTimers();
    try {
      mockRemotePort.mockResolvedValue(0);
      mockRecheckDirect.mockReturnValue(Promise.resolve('reachable'));
      let finishSlow!: (response: { status: number; headers: {}; bodyBase64: string }) => void;
      mockRequest.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishSlow = resolve;
          }),
      );
      const slow = createPinnedFetch(
        `sha256-${'a'.repeat(43)}`,
        true,
      )('https://verity.example/slow');
      await jest.advanceTimersByTimeAsync(20_000);
      expect(mockRecheckDirect).toHaveBeenCalledTimes(1);
      expect(mockCancelRequest).not.toHaveBeenCalled();
      finishSlow({ status: 200, headers: {}, bodyBase64: 'e30=' });
      await expect(slow).resolves.toMatchObject({ status: 200 });
      expect(mockRemotePort).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('gives a remembered route the cold-start grace when its recheck is inconclusive', async () => {
    jest.useFakeTimers();
    try {
      mockRemotePort.mockResolvedValueOnce(0).mockResolvedValueOnce(4_321);
      mockRecheckDirect.mockReturnValue(Promise.resolve('unknown'));
      let failDirect!: (error: Error) => void;
      mockRequest
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              failDirect = reject;
            }),
        )
        .mockResolvedValueOnce({ status: 200, headers: {}, bodyBase64: 'e30=' });
      mockCancelRequest.mockImplementation(async () => {
        failDirect(new Error('Pinned TLS transport failed [NSURLErrorDomain:-999]'));
      });
      const pending = createPinnedFetch(
        `sha256-${'a'.repeat(43)}`,
        true,
      )('https://verity.example/projects/p');
      // A probe timeout cannot tell a waking VPN from a vanished one: the
      // read keeps its grace, as a cold read does, before Uplink takes over.
      await jest.advanceTimersByTimeAsync(8_999);
      expect(mockCancelRequest).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toMatchObject({ status: 200 });
      expect(mockRequest.mock.calls[1]?.[6]).toBe(4_321);
    } finally {
      jest.useRealTimers();
    }
  });

  it('never rechecks the route under a direct mutation it could not replay', async () => {
    jest.useFakeTimers();
    try {
      mockRemotePort.mockResolvedValue(0);
      let finish!: (response: { status: number; headers: {}; bodyBase64: string }) => void;
      mockRequest.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const write = createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)(
        'https://verity.example/projects/p',
        { method: 'POST', body: '{}' },
      );
      await jest.advanceTimersByTimeAsync(20_000);
      expect(mockRecheckDirect).not.toHaveBeenCalled();
      finish({ status: 200, headers: {}, bodyBase64: 'e30=' });
      await expect(write).resolves.toMatchObject({ status: 200 });
    } finally {
      jest.useRealTimers();
    }
  });

  it('names the unanswered address when the grace period ends without recovery', async () => {
    jest.useFakeTimers();
    try {
      mockDirectVerdict.mockReturnValue(Promise.resolve('unknown'));
      let failDirect!: (error: Error) => void;
      mockRequest.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            failDirect = reject;
          }),
      );
      mockCancelRequest.mockImplementation(async () => {
        failDirect(
          new Error('Pinned TLS transport failed [NSURLErrorDomain:-999:NO_AUTH_CHALLENGE]'),
        );
      });
      mockRemotePort.mockResolvedValue(0);
      mockRemoteFailure.mockReturnValue('probe');
      const pending = createPinnedFetch(
        `sha256-${'a'.repeat(43)}`,
        true,
      )('https://verity.example/sessions');
      const outcome = pending.catch((error: Error) => error);
      await jest.advanceTimersByTimeAsync(4_000);
      // The -999 is the app's own doing and tells the user nothing.
      expect(await outcome).toMatchObject({
        name: 'VerityConnectionError',
        message:
          'Uplink probe and direct Core request failed: paired address unanswered after the route probe timed out',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a slow direct read when another read proves the route reachable', async () => {
    jest.useFakeTimers();
    try {
      mockDirectVerdict.mockReturnValue(Promise.resolve('unknown'));
      mockRemotePort.mockResolvedValue(0);
      let finishSlow!: (response: { status: number; headers: {}; bodyBase64: string }) => void;
      mockRequest
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishSlow = resolve;
            }),
        )
        .mockResolvedValueOnce({ status: 200, headers: {}, bodyBase64: 'e30=' });
      mockReportDirectSuccess.mockImplementation(() => {
        mockDirectKnownReachable.mockReturnValue(true);
      });
      const fetch = createPinnedFetch(`sha256-${'a'.repeat(43)}`, true);
      const slow = fetch('https://verity.example/slow');
      await jest.advanceTimersByTimeAsync(0);
      await expect(fetch('https://verity.example/fast')).resolves.toMatchObject({ status: 200 });
      await jest.advanceTimersByTimeAsync(4_000);
      expect(mockCancelRequest).not.toHaveBeenCalled();
      finishSlow({ status: 200, headers: {}, bodyBase64: 'e30=' });
      await expect(slow).resolves.toMatchObject({ status: 200 });
    } finally {
      jest.useRealTimers();
    }
  });

  it('reports an already-completed probe refusal without dispatching a doomed native read', async () => {
    mockDirectVerdict.mockReturnValue(Promise.resolve('dead'));
    mockDirectRefusal.mockReturnValue(
      'Pinned TLS transport failed [NSURLErrorDomain:-1003:NO_AUTH_CHALLENGE]',
    );
    mockRemotePort.mockResolvedValue(0);
    mockRemoteFailure.mockReturnValue('admission (Remote admission failed: unavailable.)');

    // An expired probe still supplies its refusal instead of a generic transport error.
    await expect(
      createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://verity.example/sessions'),
    ).rejects.toMatchObject({
      message:
        'Uplink admission (Remote admission failed: unavailable.) and direct Core request failed: Pinned TLS transport failed [NSURLErrorDomain:-1003:NO_AUTH_CHALLENGE]',
    });
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockCancelRequest).not.toHaveBeenCalled();
  });

  it('never replays a failed direct mutation through Uplink', async () => {
    mockRemotePort.mockResolvedValue(0);
    mockRequest.mockRejectedValue(new Error('Pinned TLS transport failed'));

    await expect(
      createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://verity.example/sessions', {
        method: 'POST',
        body: '{}',
      }),
    ).rejects.toMatchObject({ name: 'VerityConnectionError' });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    // A mutation asks for a route it can commit to, not one it may have to replay.
    expect(mockRemotePort.mock.calls).toEqual([['https://verity.example/sessions', false]]);
    expect(mockReportDirectFailure).toHaveBeenCalledWith('https://verity.example/sessions');
  });

  it('restores direct reachability even when Core returns an HTTP error', async () => {
    mockRemotePort.mockResolvedValue(0);
    mockRequest.mockResolvedValue({ status: 503, headers: {}, bodyBase64: 'e30=' });
    await createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://verity.example/sessions');
    expect(mockReportDirectSuccess).toHaveBeenCalledWith('https://verity.example/sessions');
    expect(mockReportDirectFailure).not.toHaveBeenCalled();
  });

  it('does not classify a successful remote response as direct reachability', async () => {
    mockRemotePort.mockResolvedValue(4321);
    mockRequest.mockResolvedValue({ status: 200, headers: {}, bodyBase64: 'e30=' });
    await createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://verity.example/sessions');
    expect(mockReportDirectSuccess).not.toHaveBeenCalled();
  });

  it('never replays a failed remote mutation on the direct route', async () => {
    mockRemotePort.mockResolvedValue(4_321);
    mockRequest.mockRejectedValue(new Error('Pinned TLS transport failed'));

    await expect(
      createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://verity.example/sessions', {
        method: 'POST',
        body: '{}',
      }),
    ).rejects.toMatchObject({ name: 'VerityConnectionError' });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    // The direct route was never tried, so nothing is known about it.
    expect(mockReportDirectFailure).not.toHaveBeenCalled();
  });

  it('cancels the direct retry when its fetch signal aborts', async () => {
    mockRemotePort.mockResolvedValue(4_321);
    let rejectDirect: ((error: Error) => void) | undefined;
    mockRequest
      .mockRejectedValueOnce(new Error('Pinned TLS transport failed'))
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectDirect = reject;
          }),
      );
    mockCancelRequest.mockImplementation(() => {
      rejectDirect?.(new Error('Cancelled'));
      return Promise.resolve();
    });
    const controller = new AbortController();
    const pending = createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)(
      'https://verity.example/sessions',
      { signal: controller.signal },
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(mockRequest).toHaveBeenCalledTimes(2);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockCancelRequest).toHaveBeenCalledWith(mockRequest.mock.calls[1]?.[0]);
  });

  it('reports both failed routes when a remote read cannot recover directly', async () => {
    mockRemotePort.mockResolvedValue(4_321);
    mockRequest.mockRejectedValue(
      new Error(
        'Pinned TLS transport failed [NSURLErrorDomain:-1004:PIN_AND_CHAIN_TRUST_ACCEPTED]',
      ),
    );

    await expect(
      createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://verity.example/sessions'),
    ).rejects.toMatchObject({
      name: 'VerityConnectionError',
      message:
        'Uplink and direct Core requests failed: Pinned TLS transport failed [NSURLErrorDomain:-1004:PIN_AND_CHAIN_TRUST_ACCEPTED]',
    });
    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(mockReportDirectFailure).toHaveBeenCalledWith('https://verity.example/sessions');
  });

  it('reports which route failed when the tunnel and direct Core request both fail', async () => {
    mockRemotePort.mockResolvedValue(0);
    mockRemoteFailure.mockReturnValue('probe');
    mockRequest.mockRejectedValue(
      new Error(
        'Call rejected: Pinned TLS transport failed [NSURLErrorDomain:-1003:NO_AUTH_CHALLENGE].',
      ),
    );

    await expect(
      createPinnedFetch(`sha256-${'a'.repeat(43)}`, true)('https://verity.example/sessions'),
    ).rejects.toMatchObject({
      name: 'VerityConnectionError',
      message:
        'Uplink probe and direct Core request failed: Pinned TLS transport failed [NSURLErrorDomain:-1003:NO_AUTH_CHALLENGE]',
    });
    // Without this the next request is routed directly again, into the same
    // dead address, instead of through Uplink.
    expect(mockReportDirectFailure).toHaveBeenCalledWith('https://verity.example/sessions');
  });

  it('uses native UTF-8 text without decoding or transferring a Base64 body', async () => {
    mockRequestV2Enabled = true;
    const json = JSON.stringify({ title: 'Plötzlich größer 🚀' });
    mockRequestV2.mockResolvedValue({
      status: 200,
      headers: { 'Content-Type': 'application/problem+json' },
      bodyText: json,
    });
    const decode = jest.spyOn(globalThis, 'atob').mockImplementation(() => {
      throw new Error('Text response must not decode Base64');
    });
    try {
      const response = await createPinnedFetch(`sha256-${'a'.repeat(43)}`)(
        'https://192.0.2.1/sessions',
      );
      expect(response.body).toBe(json);
      expect(mockRequestV2).toHaveBeenCalledTimes(1);
      expect(mockRequest).not.toHaveBeenCalled();
      expect(decode).not.toHaveBeenCalled();
    } finally {
      decode.mockRestore();
    }
  });

  it.each(['\uFEFFtext', '\uFEFF\uFEFFtext'])(
    'matches TextDecoder BOM semantics for native text %j',
    async (text) => {
      mockRequestV2Enabled = true;
      mockRequestV2.mockResolvedValue({
        status: 200,
        headers: { 'content-type': 'text/plain' },
        bodyText: text,
      });
      const response = await createPinnedFetch(`sha256-${'a'.repeat(43)}`)(
        'https://192.0.2.1/text',
      );
      expect(response.body).toBe(new TextDecoder().decode(new TextEncoder().encode(text)));
    },
  );

  it('keeps binary bytes when the V2 endpoint returns Base64', async () => {
    mockRequestV2Enabled = true;
    mockRequestV2.mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
      bodyBase64: 'AP+A',
    });
    const response = await createPinnedFetch(`sha256-${'a'.repeat(43)}`)(
      'https://192.0.2.1/download',
    );
    const body = (response as unknown as { body: BodyInit }).body;
    expect(body).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(body as ArrayBuffer)]).toEqual([0, 255, 128]);
  });

  it.each([204, 205, 304])('ignores a native text body for bodyless status %s', async (status) => {
    mockRequestV2Enabled = true;
    mockRequestV2.mockResolvedValue({ status, headers: {}, bodyText: 'ignored' });
    const response = await createPinnedFetch(`sha256-${'a'.repeat(43)}`)(
      'https://192.0.2.1/status',
    );
    expect(response.body).toBeNull();
  });

  it('does not replay a failed V2 mutation through the legacy endpoint', async () => {
    mockRequestV2Enabled = true;
    mockRequestV2.mockRejectedValue(new Error('native transport error'));
    await expect(
      createPinnedFetch(`sha256-${'a'.repeat(43)}`)('https://192.0.2.1/turn', {
        method: 'POST',
        body: 'prompt',
      }),
    ).rejects.toThrow();
    expect(mockRequestV2).toHaveBeenCalledTimes(1);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it.each([204, 205, 304])('constructs a bodyless response for status %s', async (status) => {
    mockRequest.mockResolvedValue({ status, headers: {}, bodyBase64: '' });

    const response = await createPinnedFetch(`sha256-${'a'.repeat(43)}`)(
      'https://192.0.2.1/status',
    );

    expect(response.status).toBe(status);
    expect(response.body).toBeNull();
  });

  it('decodes JSON response bytes as UTF-8 before constructing the response', async () => {
    const json = JSON.stringify({ title: 'Plötzlich größer' });
    mockRequest.mockResolvedValue({
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      bodyBase64: Buffer.from(json, 'utf8').toString('base64'),
    });

    const response = await createPinnedFetch(`sha256-${'a'.repeat(43)}`)(
      'https://192.0.2.1/sessions',
    );

    expect(response.body).toBe(json);
  });

  it('keeps binary response bytes as an ArrayBuffer', async () => {
    mockRequest.mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
      bodyBase64: 'AP+A',
    });

    const response = await createPinnedFetch(`sha256-${'a'.repeat(43)}`)(
      'https://192.0.2.1/download',
    );

    const body = (response as unknown as { body: BodyInit }).body;
    expect(body).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(body as ArrayBuffer)]).toEqual([0, 255, 128]);
  });

  it('replaces malformed bytes in a textual response like standard fetch', async () => {
    mockRequest.mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'text/plain' },
      bodyBase64: 'Z3LDvM8=',
    });

    const response = await createPinnedFetch(`sha256-${'a'.repeat(43)}`)('https://192.0.2.1/text');

    expect(response.body).toBe('grü�');
  });

  it('streams a pinned download directly into its destination', async () => {
    mockDownload.mockResolvedValue({ status: 200, uri: 'file:///cache/result.pdf' });
    await expect(
      downloadPinnedFile({
        url: 'https://192.0.2.1/file',
        destination: 'file:///cache/result.pdf',
        tlsPin: `sha256-${'b'.repeat(43)}`,
      }),
    ).resolves.toBe('file:///cache/result.pdf');
  });

  it('rejects an unsuccessful native download', async () => {
    mockDownload.mockResolvedValue({ status: 401, uri: 'file:///cache/result.pdf' });
    await expect(
      downloadPinnedFile({
        url: 'https://192.0.2.1/file',
        destination: 'file:///cache/result.pdf',
        tlsPin: `sha256-${'b'.repeat(43)}`,
      }),
    ).rejects.toThrow('status 401');
  });
});

it('forwards native policy close codes to the live connection', async () => {
  mockOpenWebSocket.mockResolvedValue('socket-1');
  const socket = createPinnedWebSocket('wss://core.example/live', 'pin');
  const closed = jest.fn();
  socket.addEventListener('close', closed);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  mockSocketListener({ id: 'socket-1', type: 'close', code: 1008 });
  expect(closed).toHaveBeenCalledWith(expect.objectContaining({ code: 1008 }));
  socket.close();
});

it('exports bounded native metrics without leaking unknown fields or requiring a new native build', () => {
  mockNativeTimings = undefined;
  expect(exportPinnedTransportTimings()).toEqual({ available: false, records: [], omitted: 0 });
  mockNativeTimings = () => ({
    omitted: 7,
    records: Array.from({ length: 40 }, (_, i) => ({
      requestId: `opaque-${i}`,
      metricsAvailable: true,
      url: 'secret-url',
      nativeResumeMs: 4,
      nativePromiseResolveWallMs: 123,
      nativeWorkEntryWallMs: 100,
      route: 'direct',
      transactions: Array.from({ length: 10 }, () => ({
        protocol: 'h2',
        reusedConnection: true,
        requestStartMs: 5,
        headers: 'secret',
      })),
    })),
  });
  const result = exportPinnedTransportTimings();
  expect(result.records).toHaveLength(32);
  expect(result.records[0]?.transactions).toHaveLength(4);
  expect(result.omitted).toBe(7);
  expect(result.records[0]).toMatchObject({
    nativePromiseResolveWallMs: 123,
    nativeWorkEntryWallMs: 100,
  });
  expect(JSON.stringify(result)).not.toContain('secret');
  mockNativeTimings = undefined;
});

it('correlates pinned dispatch and native return with the originating switch', async () => {
  const trace = beginSessionSwitch('private-pinned-target');
  const requestId = beginSwitchTransportRequest(trace, 'events')!;
  mockRequest.mockResolvedValue({ status: 200, headers: {}, bodyBase64: 'e30=' });
  await createPinnedFetch(`sha256-${'a'.repeat(43)}`)(
    'https://verity.example/sessions/private/events',
    {
      headers: { 'x-verity-switch-request': requestId },
    },
  );
  const request = exportSessionSwitchTimings().at(-1)!.transportRequests[0]!;
  expect(request.phases.map((p) => p.phase)).toEqual([
    'fetch-dispatch',
    'pinned-entry',
    'remote-availability-ready',
    'body-encoded',
    'route-ready',
    'lane-admitted',
    'native-dispatch',
    'native-promise-returned',
    'native-return',
  ]);
  expect(request.phases.at(-1)?.value).toEqual(expect.any(Number));
  expect(JSON.stringify(request)).not.toContain('private');
});

it('dispatches a bodyless interactive direct read without yielding to JS scheduling', async () => {
  const trace = beginSessionSwitch('entry');
  const requestId = beginSwitchTransportRequest(trace, 'events')!;
  mockRemoteAvailable.mockReturnValueOnce(false);
  mockRequest.mockClear().mockResolvedValue({ status: 200, headers: {}, bodyBase64: 'e30=' });
  const pending = createPinnedFetch('pin', true)('https://verity.example/events', {
    transportLane: 'interactive',
    headers: { 'x-verity-switch-request': requestId },
  } as RequestInit);
  // A no-op await lets unrelated JS work delay native dispatch again.
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(
    exportSessionSwitchTimings()
      .at(-1)!
      .transportRequests[0]!.phases.map((p) => p.phase),
  ).toEqual([
    'fetch-dispatch',
    'pinned-entry',
    'remote-availability-ready',
    'body-encoded',
    'route-ready',
    'lane-admitted',
    'native-dispatch',
    'native-promise-returned',
  ]);
  await pending;
});

it('marks promise return before settlement and keeps a rapid replacement trace separate', async () => {
  const trace = beginSessionSwitch('old-target');
  const requestId = beginSwitchTransportRequest(trace, 'events')!;
  let resolve!: (response: { status: number; headers: {}; bodyBase64: string }) => void;
  mockRemoteAvailable.mockReturnValueOnce(false);
  mockRequest.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const pending = createPinnedFetch('pin', true)('https://verity.example/events', {
    transportLane: 'interactive',
    headers: { 'x-verity-switch-request': requestId },
  } as RequestInit);
  const phases = () =>
    exportSessionSwitchTimings()
      .find((item) => item.switchId === trace.id)!
      .transportRequests[0]!.phases.map((phase) => phase.phase);
  expect(phases()).toContain('native-promise-returned');
  expect(phases()).not.toContain('native-return');
  const replacement = beginSessionSwitch('new-target');
  resolve({ status: 200, headers: {}, bodyBase64: 'e30=' });
  await pending;
  expect(
    exportSessionSwitchTimings().find((item) => item.switchId === replacement.id)!
      .transportRequests,
  ).toHaveLength(0);
});

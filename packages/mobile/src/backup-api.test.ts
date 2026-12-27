import { expect, it, vi } from 'vitest';
import { VerityClient, backupStatusSchema } from './api.js';

const offer = {
  id: '6a5c3a52-36f1-4c39-9c51-2a1e2b0d6b7e',
  recoveryKey: 'verity-recovery-v1.sample',
  expiresAt: 1,
};
const job = {
  format: 1,
  installationId: '1f0e4a0e-2b8f-4a7e-9d3c-5b6a7c8d9e0f',
  id: '0b7d6c5e-4f3a-4b2c-8d1e-9f0a1b2c3d4e',
  status: 'running',
  phase: 'database',
  startedAt: 1,
  finishedAt: null,
  snapshot: null,
  error: null,
};

const random = (length: number) => new Uint8Array(length).fill(7);

function client(body: unknown) {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })));
  return {
    fetch,
    client: new VerityClient({
      baseUrl: 'https://core.example',
      fetch,
      getToken: () => 'paired-token',
    }),
  };
}

it('confirms setup and key replacement with the offered key and always replaces as lost', async () => {
  const { fetch, client: api } = client(offer);
  expect(await api.beginBackupSetup(random)).toEqual(offer);
  await api.confirmBackupSetup(offer);
  await api.beginBackupKeyReplacement(random);
  await api.confirmBackupKeyReplacement(offer);
  const calls = fetch.mock.calls.map(([url, init]) => [
    (url as string).replace('https://core.example', ''),
    init?.method,
    { ...(JSON.parse(init?.body as string) as object), sealTo: undefined },
  ]);
  expect(calls).toEqual([
    ['/api/backups/setup', 'POST', {}],
    ['/api/backups/setup/confirm', 'POST', { id: offer.id, recoveryKey: offer.recoveryKey }],
    ['/api/backups/key-replacement', 'POST', { reason: 'lost' }],
    [
      '/api/backups/key-replacement/confirm',
      'POST',
      { id: offer.id, recoveryKey: offer.recoveryKey },
    ],
  ]);
  expect(fetch.mock.calls[1]?.[1]?.headers).toMatchObject({
    authorization: 'Bearer paired-token',
    'content-type': 'application/json',
  });
});

it('sends policy changes and probe polls to their routes', async () => {
  const { fetch, client: api } = client(job);
  await api.setBackupPolicy({ intervalMs: 3600000 });
  await api.getBackupProbe(job.id);
  await api.cancelBackupProbe(job.id);
  expect(
    fetch.mock.calls.map(([url, init]) => [(url as string).split('/api')[1], init?.method]),
  ).toEqual([
    ['/backups/policy', 'PATCH'],
    [`/backups/probes/${job.id}`, 'GET'],
    [`/backups/probes/${job.id}/cancel`, 'POST'],
  ]);
  expect(fetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ intervalMs: 3600000 }));
});

it('accepts unavailable reasons from older servers and the configured status', () => {
  expect(
    backupStatusSchema.parse({ available: false, reason: 'recovery-validation-pending' }),
  ).toEqual({ available: false, reason: 'recovery-validation-pending' });
  expect(
    backupStatusSchema.parse({
      available: true,
      configured: true,
      paused: false,
      intervalMs: 21600000,
      lastSuccess: null,
      capturing: true,
      lastProbe: null,
      probe: null,
      alerts: [],
    }),
  ).toMatchObject({ available: true, capturing: true });
});

it('starts exactly one authenticated backup and propagates a busy response', async () => {
  const { fetch, client: api } = client({ startedAt: 123 });
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ startedAt: 123 }), { status: 202 }));
  expect(await api.startBackupNow()).toEqual({ startedAt: 123 });
  expect(fetch).toHaveBeenCalledWith(
    'https://core.example/api/backups/start',
    expect.objectContaining({
      method: 'POST',
      body: '{}',
      headers: expect.objectContaining({ authorization: 'Bearer paired-token' }),
    }),
  );
  fetch.mockResolvedValueOnce(new Response('{}', { status: 409 }));
  await expect(api.startBackupNow()).rejects.toMatchObject({ status: 409 });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('only advertises manual backup with valid status data', async () => {
  const status = { available: true, configured: true, alerts: [] };
  const manual = {
    startedAt: null,
    nextAttemptAt: 123,
    availableBytes: '9007199254740993',
    estimate: { bytes: '100', at: 10 },
    insufficient: false,
    blocked: false,
    sameDisk: null,
  };
  expect(await client({ ...status, manual }).client.getBackupStatus()).toEqual({
    ...status,
    manual,
  });
  expect(backupStatusSchema.parse(status)).toEqual(status);
  expect(
    backupStatusSchema.parse({ ...status, manual: { ...manual, availableBytes: 'unknown' } }),
  ).toEqual(status);
});

it('bounds a stalled status request and allows the next poll', async () => {
  vi.useFakeTimers();
  try {
    const status = { available: false, reason: 'installer-required' };
    const { client: api, fetch } = client(status);
    fetch.mockImplementationOnce(() => new Promise<Response>(() => {}));
    const failure = expect(api.getBackupStatus()).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(15000);
    await failure;
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(await api.getBackupStatus()).toEqual(status);
  } finally {
    vi.useRealTimers();
  }
});

it('drops unsafe compact details without losing the last complete success', () => {
  const status = { available: true, configured: true, lastSuccess: 2, alerts: [] };
  const compact = {
    direct: 3,
    rebuilt: 5,
    large: 0,
    excluded: 0,
    projects: 1,
    affected: 1,
    directBytes: '100',
    rebuiltBytes: '200',
    estimate: null,
    addedBytes: null,
    reasons: ['unstable'],
    projectRefs: ['#1'],
  };
  expect(backupStatusSchema.parse({ ...status, compact })).toMatchObject({ compact });
  expect(
    backupStatusSchema.parse({
      ...status,
      compact: { ...compact, projectRefs: ['/private/file'] },
    }),
  ).toEqual(status);
});

it('switches remote copies and reads their status, or none it does not understand', async () => {
  const { fetch, client: api } = client({ ok: true });
  await api.backupRemote.setEnabled(true);
  await api.backupRemote.setLocalHistory(false);
  await api.backupRemote.retry();
  expect(
    fetch.mock.calls.map(([url, init]) => [
      (url as string).split('/api')[1],
      init?.method,
      init?.body,
    ]),
  ).toEqual([
    ['/backups/locations', 'PATCH', '{"remote":true}'],
    ['/backups/locations', 'PATCH', '{"localHistory":false}'],
    ['/backups/remote/retry', 'POST', '{}'],
  ]);
  const status = { available: true, configured: true, alerts: [] };
  const remote = {
    enabled: true,
    localHistory: true,
    blocked: 'a-newer-reason',
    lastCopy: { at: 5, usedBytes: null },
    uploading: { uploadedBytes: 1, totalBytes: null },
    failure: { code: 'a-newer-code', since: 4 },
  };
  expect(backupStatusSchema.parse({ ...status, remote })).toMatchObject({ remote });
  expect(backupStatusSchema.parse({ ...status, remote: { enabled: 'yes' } })).toMatchObject({
    remote: undefined,
  });
});

it('keeps Git checks and the tested snapshot time, discarding unsafe detail without losing the failure', () => {
  const attempt = {
    startedAt: 1,
    failure: { stage: 'publication', reason: 'incomplete', gitReason: 'signal' },
  };
  const check = {
    projectRef: '7b208dc8-3b55-4c64-b206-62ea7dacaaae',
    reason: 'signal',
    outputTruncated: false,
  };
  const status = {
    available: true,
    configured: true,
    lastProbe: { capturedAt: 1, sequence: 1, finishedAt: 4 },
    alerts: [],
    attempt: { ...attempt, gitChecks: [check] },
  };
  expect(backupStatusSchema.parse(status)).toEqual(status);
  expect(
    backupStatusSchema.parse({
      ...status,
      attempt: { ...attempt, gitChecks: [{ ...check, projectRef: '/private' }] },
    }),
  ).toEqual({ ...status, attempt });
});

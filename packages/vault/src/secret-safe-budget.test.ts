import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DopplerSecretResolutionError } from './doppler-secret-download.js';
import { RestrictedHttpJsonRejectedError } from './restricted-http-json-connector.js';
import {
  releaseSecretValue,
  secretHttpSocketPath,
  startSecretHttpServer,
  useSecretHttp,
  type SecretHttpServer,
} from './secret-http-service.js';

let root: string | undefined;
let safe: SecretHttpServer | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await safe?.close();
  safe = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

type Resolver = NonNullable<Parameters<typeof startSecretHttpServer>[0]['resolveSecret']>;

async function start(resolveSecret: Resolver, resolutionBudgetMs?: number): Promise<string> {
  root = await mkdtemp(join(tmpdir(), 'vsb-'));
  const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
  safe = await startSecretHttpServer({
    socketPath,
    resolveSecret,
    transport: async () => {
      throw new Error('the upstream must not be reached');
    },
    ...(resolutionBudgetMs === undefined ? {} : { resolutionBudgetMs }),
  });
  return socketPath;
}

/** A Doppler download that only ends when the Safe cancels it, as a real one does. */
const waitForCancel: Resolver = (_source, signal) =>
  new Promise((_resolve, reject) => {
    const cancel = (): void =>
      reject(
        new DopplerSecretResolutionError(
          'Secret resolution failed during Doppler request timeout. No secret value was exposed.',
          'Doppler request timeout',
        ),
      );
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });

const source = {
  dopplerProject: 'acme',
  dopplerConfig: 'prd',
  secretName: 'API_TOKEN',
  token: 'dp.st.prd.token',
};

describe('Safe Doppler budget', () => {
  // A JWT reads up to four values. A budget per value would let them add up past the
  // Server's wait, which then gives up with a bare rejection while the Safe still fetches.
  it('shares one budget across every value of a request', async () => {
    const signals: AbortSignal[] = [];
    const socketPath = await start((input, signal) => {
      signals.push(signal);
      return input.secretName === 'ASC_KEY_P8'
        ? Promise.resolve(Buffer.from('not a pem'))
        : waitForCancel(input, signal);
    }, 50);
    let asked = false;
    await expect(
      useSecretHttp({
        socketPath,
        projectId: 'p',
        request: {
          method: 'GET',
          url: 'https://api.appstoreconnect.apple.com/v1/apps',
          secretAlias: 'ASC_KEY_P8',
          auth: {
            kind: 'jwt',
            algorithm: 'ES256',
            issuer: { alias: 'ASC_ISSUER_ID' },
            audience: 'appstoreconnect-v1',
          },
        },
        secrets: [
          { ...source, reference: 'ASC_KEY_P8', secretName: 'ASC_KEY_P8' },
          { ...source, reference: 'ASC_ISSUER_ID', secretName: 'ASC_ISSUER_ID' },
        ],
        authorize: async () => (asked = true),
      }),
    ).rejects.toBeInstanceOf(RestrictedHttpJsonRejectedError);
    // Not the invalid key: a key that fails to sign surfaces as BrokeredJwtError, and
    // signing starts only after every value resolved. The rejection is the budget's.
    expect(signals).toHaveLength(2);
    expect(signals[1]).toBe(signals[0]);
    expect(signals[0]!.aborted).toBe(true);
    expect(asked).toBe(false);
  });

  it('reports a release that outlasts the budget as a Doppler timeout', async () => {
    const socketPath = await start(waitForCancel, 50);
    await expect(releaseSecretValue({ socketPath, projectId: 'p', source })).rejects.toMatchObject({
      phase: 'Doppler request timeout',
    });
  });

  // The production resolver must hand the budget to the Doppler download itself;
  // otherwise the download runs its full retry schedule after the budget is gone.
  it('passes the budget to the real Doppler download', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', () => {
      calls += 1;
      return new Promise<never>(() => undefined);
    });
    root = await mkdtemp(join(tmpdir(), 'vsb-'));
    const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
    safe = await startSecretHttpServer({ socketPath, resolutionBudgetMs: 50 });
    await expect(releaseSecretValue({ socketPath, projectId: 'p', source })).rejects.toMatchObject({
      phase: 'Doppler request timeout',
    });
    expect(calls).toBe(1);
  });

  it('cancels the Doppler download when the Server leaves', async () => {
    let seen: AbortSignal | undefined;
    const socketPath = await start((input, signal) => {
      seen = signal;
      return waitForCancel(input, signal);
    });
    const leaving = new AbortController();
    const failure = releaseSecretValue({
      socketPath,
      projectId: 'p',
      source,
      signal: leaving.signal,
    });
    await vi.waitFor(() => expect(seen).toBeDefined());
    expect(seen!.aborted).toBe(false);
    leaving.abort();
    await expect(failure).rejects.toBeInstanceOf(DopplerSecretResolutionError);
    await vi.waitFor(() => expect(seen!.aborted).toBe(true));
  });
});

import { describe, expect, it } from 'vitest';

import { resolveDopplerProjectSecret, type DopplerFetch } from './doppler-secret-download.js';

function resolve(fetch: DopplerFetch, signal?: AbortSignal) {
  return resolveDopplerProjectSecret({
    projectId: 'project-1',
    dopplerProject: 'acme',
    dopplerConfig: 'prd',
    secretName: 'API_TOKEN',
    token: Buffer.from('dp.st.prd.token'),
    fetch,
    ...(signal === undefined ? {} : { signal }),
  });
}

const unavailable = () =>
  Promise.resolve(new Response('busy', { status: 503 })) as ReturnType<DopplerFetch>;

// A cancelled caller must not keep Doppler busy with the person's token: each retry would
// otherwise run on for up to three 15 s attempts after nobody waits for the answer.
describe('Doppler download cancellation', () => {
  it('starts no request once the caller has cancelled', async () => {
    let calls = 0;
    const failure = resolve(() => {
      calls += 1;
      return unavailable();
    }, AbortSignal.abort());
    await expect(failure).rejects.toMatchObject({ phase: 'Doppler request timeout' });
    expect(calls).toBe(0);
  });

  it('abandons the running request without retrying it', async () => {
    let calls = 0;
    const controller = new AbortController();
    const failure = resolve(() => {
      calls += 1;
      setTimeout(() => controller.abort(), 10);
      return new Promise<never>(() => undefined);
    }, controller.signal);
    await expect(failure).rejects.toMatchObject({ phase: 'Doppler request timeout' });
    expect(calls).toBe(1);
  });

  it('ends a retry pause early and starts no further attempt', async () => {
    let calls = 0;
    const controller = new AbortController();
    const started = Date.now();
    const failure = resolve(() => {
      calls += 1;
      // The first answer is retryable; the caller leaves during the pause that follows.
      setTimeout(() => controller.abort(), 20);
      return unavailable();
    }, controller.signal);
    await expect(failure).rejects.toMatchObject({ phase: 'Doppler request timeout' });
    expect(calls).toBe(1);
    // The default pause is 250 ms; ending well before it shows the pause was cut short.
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('still retries a transient failure when nobody cancels', async () => {
    let calls = 0;
    const value = await resolve(() => {
      calls += 1;
      return calls === 1
        ? unavailable()
        : Promise.resolve(new Response(JSON.stringify({ API_TOKEN: 'value' }), { status: 200 }));
    });
    expect(Buffer.from(value).toString('utf8')).toBe('value');
    expect(calls).toBe(2);
  });
});

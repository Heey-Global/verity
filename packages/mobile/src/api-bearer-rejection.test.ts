import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { BEARER_REJECTED_MESSAGE, VerityApiError, VerityClient } from './api.js';

function respond(status: number, body: unknown): typeof fetch {
  return () =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
}

describe('bearer rejection', () => {
  // The app only forgets a device credential on this exact refusal. If the gate's
  // wording drifts, a revoked token would stay loaded and every request would
  // fail without ever returning the operator to the unlock screen.
  it('matches the refusal the server auth gate sends', () => {
    const gate = readFileSync(new URL('../../server/src/server-http.ts', import.meta.url), 'utf8');
    expect(gate).toContain(`reply.code(401).send({ error: '${BEARER_REJECTED_MESSAGE}' })`);
  });

  it('reports the token the refused request carried', async () => {
    const onUnauthorized = vi.fn();
    const client = new VerityClient({
      baseUrl: 'http://host',
      fetch: respond(401, { error: BEARER_REJECTED_MESSAGE }),
      getToken: () => 'token-sent',
      onUnauthorized,
    });
    await expect(client.listSessions()).rejects.toBeInstanceOf(VerityApiError);
    expect(onUnauthorized).toHaveBeenCalledWith('token-sent');
  });

  it.each([
    ['a route refusing a missing profile', { error: 'User identity required' }],
    ['a route wanting a device credential', { error: 'device credential required' }],
    ['a relay answering without a JSON body', 'Unauthorized'],
  ])('keeps the bearer on %s', async (_case, body) => {
    // Each of these answered 401 to a request with a valid bearer and used to
    // wipe it, sending a paired device back to the master-password screen.
    const onUnauthorized = vi.fn();
    const client = new VerityClient({
      baseUrl: 'http://host',
      fetch: respond(401, body),
      getToken: () => 'valid-token',
      onUnauthorized,
    });
    await expect(client.listSessions()).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('keeps the bearer when a background upload is refused for another reason', async () => {
    const upload = vi.fn().mockResolvedValue({
      status: 401,
      body: JSON.stringify({ error: 'User identity required' }),
      headers: {},
    });
    const onUnauthorized = vi.fn();
    const client = new VerityClient({
      baseUrl: 'http://host',
      getToken: () => 'valid-token',
      onUnauthorized,
    });
    await expect(
      client.uploadMeetingAudio('s1', {
        fileName: 'meeting.m4a',
        mediaType: 'audio/mp4',
        data: Object.assign(new Blob(['audio']), { upload }),
      }),
    ).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});

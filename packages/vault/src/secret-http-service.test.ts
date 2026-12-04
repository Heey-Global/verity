import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { BrokeredJwtError } from './brokered-jwt.js';
import {
  restrictedHttpRequestHash,
  RestrictedHttpJsonRejectedError,
  type RestrictedHttpJsonTransport,
} from './restricted-http-json-connector.js';
import {
  SecretSafeUnavailableError,
  secretHttpSocketPath,
  startSecretHttpServer,
  useSecretHttp,
  type SecretHttpServer,
} from './secret-http-service.js';

const request = {
  method: 'GET',
  url: 'https://api.example.com/v1/items',
  secretAlias: 'API_TOKEN',
  auth: { header: 'authorization', scheme: 'Bearer' },
} as const;
const secrets = [
  {
    reference: 'API_TOKEN',
    dopplerProject: 'acme',
    dopplerConfig: 'prod',
    secretName: 'API_TOKEN',
    token: 'dp.st.prod.token',
  },
];

let root: string | undefined;
let server: SecretHttpServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function start(options: {
  resolveSecret?: Parameters<typeof startSecretHttpServer>[0]['resolveSecret'];
  transport: RestrictedHttpJsonTransport;
}): Promise<string> {
  root = await mkdtemp(join(tmpdir(), 'vsh-'));
  const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
  server = await startSecretHttpServer({
    socketPath,
    resolveSecret: options.resolveSecret ?? (async () => Buffer.from('secret-value-marker')),
    transport: options.transport,
  });
  return socketPath;
}

describe('Safe brokered HTTP dialogue', () => {
  it('commits the approval only when the Safe is ready, and returns the redacted answer', async () => {
    const order: string[] = [];
    const socketPath = await start({
      resolveSecret: async (source) => {
        order.push(`resolve ${source.secretName} with ${source.token} for ${source.projectId}`);
        return Buffer.from('secret-value-marker');
      },
      transport: async (input) => {
        order.push('address checked');
        await input.authorizeRequest();
        order.push(`connect ${input.hostname} ${input.headers['authorization'] ?? ''}`);
        return { status: 200, body: JSON.stringify({ echoed: 'secret-value-marker' }) };
      },
    });
    const hashes: string[] = [];
    const result = await useSecretHttp({
      socketPath,
      projectId: 'project-1',
      request,
      secrets,
      authorize: async (hash) => {
        hashes.push(hash);
        order.push('approval consumed');
        return true;
      },
    });
    expect(order).toEqual([
      'resolve API_TOKEN with dp.st.prod.token for project-1',
      'address checked',
      'approval consumed',
      'connect api.example.com Bearer secret-value-marker',
    ]);
    // The fence key is the one the in-process connector used, so durable
    // consumption records stay valid across the move.
    expect(hashes).toEqual([restrictedHttpRequestHash(request)]);
    expect(JSON.stringify(result)).not.toContain('secret-value-marker');
    expect(result.status).toBe(200);
  });

  it('never connects when the Server refuses the approval', async () => {
    // The client rejects as soon as it refused, before the Safe acts on the
    // refusal, so wait for the Safe's own verdict instead of sampling a flag.
    let gate: string | undefined;
    const socketPath = await start({
      transport: async (input) => {
        await input.authorizeRequest().then(
          () => (gate = 'connected'),
          (error: unknown) => {
            gate = 'stopped';
            throw error;
          },
        );
        return { status: 200, body: null };
      },
    });
    await expect(
      useSecretHttp({ socketPath, projectId: 'p', request, secrets, authorize: async () => false }),
    ).rejects.toBeInstanceOf(RestrictedHttpJsonRejectedError);
    await expect.poll(() => gate).toBe('stopped');
  });

  it('treats a failing authority check as a refusal', async () => {
    // The client rejects as soon as it refused, before the Safe acts on the
    // refusal, so wait for the Safe's own verdict instead of sampling a flag.
    let gate: string | undefined;
    const socketPath = await start({
      transport: async (input) => {
        await input.authorizeRequest().then(
          () => (gate = 'connected'),
          (error: unknown) => {
            gate = 'stopped';
            throw error;
          },
        );
        return { status: 200, body: null };
      },
    });
    await expect(
      useSecretHttp({
        socketPath,
        projectId: 'p',
        request,
        secrets,
        authorize: async () => {
          throw new Error('session retired');
        },
      }),
    ).rejects.toBeInstanceOf(RestrictedHttpJsonRejectedError);
    await expect.poll(() => gate).toBe('stopped');
  });

  // A Doppler failure must leave the approval unused so the agent can retry.
  it('does not ask for the approval when the secret cannot be fetched', async () => {
    const socketPath = await start({
      resolveSecret: async () => {
        throw new Error('Doppler unavailable');
      },
      transport: async () => {
        throw new Error('must not be reached');
      },
    });
    let asked = false;
    await expect(
      useSecretHttp({
        socketPath,
        projectId: 'p',
        request,
        secrets,
        authorize: async () => (asked = true),
      }),
    ).rejects.toBeInstanceOf(RestrictedHttpJsonRejectedError);
    expect(asked).toBe(false);
  });

  it('refuses a reference the Server supplied no source for', async () => {
    const socketPath = await start({
      transport: async () => {
        throw new Error('must not be reached');
      },
    });
    await expect(
      useSecretHttp({
        socketPath,
        projectId: 'p',
        request: { ...request, secretAlias: 'OTHER_TOKEN' },
        secrets,
        authorize: async () => true,
      }),
    ).rejects.toBeInstanceOf(RestrictedHttpJsonRejectedError);
  });

  it('aborts the upstream request when the Server goes away', async () => {
    let upstreamSignal: AbortSignal | undefined;
    const socketPath = await start({
      transport: async (input) => {
        await input.authorizeRequest();
        upstreamSignal = input.signal;
        return new Promise((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      },
    });
    const abort = new AbortController();
    const call = useSecretHttp({
      socketPath,
      projectId: 'p',
      request,
      secrets,
      authorize: async () => {
        setTimeout(() => abort.abort(), 20);
        return true;
      },
      signal: abort.signal,
    });
    await expect(call).rejects.toBeInstanceOf(RestrictedHttpJsonRejectedError);
    await expect.poll(() => upstreamSignal?.aborted).toBe(true);
  });

  it('carries a JWT key mismatch back as the same error', async () => {
    const socketPath = await start({
      resolveSecret: async () => Buffer.from('not a pem'),
      transport: async () => {
        throw new Error('must not be reached');
      },
    });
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
            issuer: { literal: 'issuer.example' },
            audience: 'appstoreconnect-v1',
          },
        },
        secrets: [{ ...secrets[0]!, reference: 'ASC_KEY_P8', secretName: 'ASC_KEY_P8' }],
        authorize: async () => true,
      }),
    ).rejects.toBeInstanceOf(BrokeredJwtError);
  });

  // The Server owns the approval: a Safe that answers without asking for it, or asks
  // for a different request's fence, must not get its result accepted.
  it.each([
    ['answers without asking for the approval', () => ({ type: 'result', status: 200, body: {} })],
    [
      'asks for the fence of another request',
      () => ({ type: 'ready', requestHash: 'a'.repeat(64) }),
    ],
  ])('refuses a Safe that %s', async (_case, firstReply) => {
    root = await mkdtemp(join(tmpdir(), 'vsh-'));
    const socketPath = join(root, 'secret-http.sock');
    const fake: Server = createServer((socket) => {
      socket.once('data', () => {
        socket.write(`${JSON.stringify(firstReply())}\n`);
        socket.write(`${JSON.stringify({ type: 'result', status: 200, body: {} })}\n`);
      });
    });
    await new Promise<void>((resolve) => fake.listen(socketPath, resolve));
    let asked = false;
    try {
      await expect(
        useSecretHttp({
          socketPath,
          projectId: 'p',
          request,
          secrets,
          authorize: async () => (asked = true),
        }),
      ).rejects.toBeInstanceOf(RestrictedHttpJsonRejectedError);
    } finally {
      await new Promise((resolve) => fake.close(resolve));
    }
    expect(asked).toBe(false);
  });

  // No silent fallback: a Server whose gateway predates this socket must say so.
  it('reports an unreachable Safe distinctly', async () => {
    root = await mkdtemp(join(tmpdir(), 'vsh-'));
    await expect(
      useSecretHttp({
        socketPath: join(root, 'secret-http.sock'),
        projectId: 'p',
        request,
        secrets,
        authorize: async () => true,
      }),
    ).rejects.toBeInstanceOf(SecretSafeUnavailableError);
  });
});

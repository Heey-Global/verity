import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { DopplerSecretResolutionError } from './doppler-secret-download.js';
import {
  assertSecretSafeOperation,
  issueSecretPlaceholder,
  renewSecretPlaceholder,
  revokeSecretPlaceholder,
  SecretSafeOutdatedError,
  SecretSafeUnavailableError,
  secretHttpSocketPath,
  startSecretHttpServer,
  type SecretHttpServer,
} from './secret-http-service.js';
import { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';
import {
  PLACEHOLDER_VALUE_BYTES,
  PLACEHOLDER_VALUE_MIN_BYTES,
  SecretPlaceholderRefusedError,
} from './secret-placeholder-socket.js';

const PEER = 'ab'.repeat(32);
const source = {
  dopplerProject: 'acme',
  dopplerConfig: 'prod',
  secretName: 'API_TOKEN',
  token: 'dp.st.prod.token',
};
const request = {
  purpose: 'cli' as const,
  projectId: 'project-1',
  peerFingerprint: PEER,
  destinations: ['api.example.com'],
  ttlSeconds: 60,
};

let root: string | undefined;
let safe: SecretHttpServer | undefined;
afterEach(async () => {
  await safe?.close();
  safe = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function start(
  options: {
    placeholders?: SecretPlaceholderRegistry;
    resolve?: () => Promise<Uint8Array>;
  } = {},
): Promise<string> {
  root = await mkdtemp(join(tmpdir(), 'vsp-'));
  const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
  safe = await startSecretHttpServer({
    socketPath,
    resolveSecret: options.resolve ?? (async () => Buffer.from('sk_live_value')),
    placeholders: () => options.placeholders,
    placeholderPeerProject: (fingerprint) => (fingerprint === PEER ? 'project-1' : undefined),
  });
  return socketPath;
}

describe('placeholder dialogues on the Safe socket', () => {
  // The Server checks this before it offers placeholder delivery; an older Safe gets none.
  it('offers the placeholder capability only with a registry', async () => {
    const without = await start();
    await expect(assertSecretSafeOperation(without, 'placeholder')).rejects.toBeInstanceOf(
      SecretSafeOutdatedError,
    );
    await safe!.close();
    safe = undefined;
    await rm(root!, { recursive: true, force: true });
    const withRegistry = await start({ placeholders: new SecretPlaceholderRegistry() });
    await expect(assertSecretSafeOperation(withRegistry, 'placeholder')).resolves.toBeUndefined();
  });

  it('issues a placeholder and keeps the value inside the Safe', async () => {
    const placeholders = new SecretPlaceholderRegistry();
    const socketPath = await start({ placeholders });
    const issued = await issueSecretPlaceholder({ socketPath, request, source });
    expect(JSON.stringify(issued)).not.toContain('sk_live_value');
    expect(placeholders.exchange(PEER, 'api.example.com', issued.placeholder)?.toString()).toBe(
      'sk_live_value',
    );
  });

  it('renews, narrows and revokes over the socket', async () => {
    const placeholders = new SecretPlaceholderRegistry();
    const socketPath = await start({ placeholders });
    const { placeholder } = await issueSecretPlaceholder({
      socketPath,
      request: { ...request, destinations: ['api.example.com', 'files.example.com'] },
      source,
    });
    await renewSecretPlaceholder({
      socketPath,
      request: { placeholder, destinations: ['files.example.com'], ttlSeconds: 120 },
    });
    expect(placeholders.exchange(PEER, 'api.example.com', placeholder)).toBeUndefined();
    expect(placeholders.exchange(PEER, 'files.example.com', placeholder)).toBeDefined();
    await revokeSecretPlaceholder({ socketPath, request: { placeholder } });
    expect(placeholders.size).toBe(0);
    // Revoking an unknown placeholder succeeds, so a Server retry is safe.
    await expect(
      revokeSecretPlaceholder({ socketPath, request: { placeholder } }),
    ).resolves.toBeUndefined();
    await expect(
      renewSecretPlaceholder({
        socketPath,
        request: { placeholder, destinations: ['files.example.com'], ttlSeconds: 60 },
      }),
    ).rejects.toBeInstanceOf(SecretPlaceholderRefusedError);
  });

  // A renewal cancelled before it is sent must not reach the Safe.
  it('sends no renewal once its signal is aborted', async () => {
    const placeholders = new SecretPlaceholderRegistry();
    const socketPath = await start({ placeholders });
    const { placeholder } = await issueSecretPlaceholder({
      socketPath,
      request: { ...request, destinations: ['api.example.com', 'files.example.com'] },
      source,
    });
    await expect(
      renewSecretPlaceholder({
        socketPath,
        request: { placeholder, destinations: ['files.example.com'], ttlSeconds: 60 },
        signal: AbortSignal.abort(),
      }),
    ).rejects.toBeInstanceOf(SecretSafeUnavailableError);
    // A frame written despite the abort would be handled before this later round trip.
    await revokeSecretPlaceholder({
      socketPath,
      request: { placeholder: `verity-ph-${'Z'.repeat(43)}` },
    });
    // A renewal that arrived would have narrowed the placeholder to files.example.com.
    expect(placeholders.exchange(PEER, 'api.example.com', placeholder)).toBeDefined();
  });

  it('refuses to issue without a registry, before resolving the value', async () => {
    let resolved = 0;
    const socketPath = await start({
      resolve: async () => {
        resolved += 1;
        return Buffer.from('sk_live_value');
      },
    });
    await expect(issueSecretPlaceholder({ socketPath, request, source })).rejects.toBeInstanceOf(
      SecretPlaceholderRefusedError,
    );
    expect(resolved).toBe(0);
  });

  // A stopped gateway ended every placeholder; the Server's cleanup must not fail on it.
  it('answers a revoke without a running gateway', async () => {
    const socketPath = await start();
    await expect(
      revokeSecretPlaceholder({
        socketPath,
        request: { placeholder: `verity-ph-${'A'.repeat(43)}` },
      }),
    ).resolves.toBeUndefined();
  });

  // The Safe knows which project each egress certificate belongs to; a value is never
  // bound to another project's sandbox, whatever the request says.
  it('refuses to bind a placeholder to a peer of another project, before resolving', async () => {
    let resolved = 0;
    const placeholders = new SecretPlaceholderRegistry();
    const socketPath = await start({
      placeholders,
      resolve: async () => {
        resolved += 1;
        return Buffer.from('sk_live_value');
      },
    });
    for (const wrong of [
      { ...request, projectId: 'project-2' },
      { ...request, peerFingerprint: 'cd'.repeat(32) },
    ])
      await expect(
        issueSecretPlaceholder({ socketPath, request: wrong, source }),
      ).rejects.toBeInstanceOf(SecretPlaceholderRefusedError);
    expect(resolved).toBe(0);
    expect(placeholders.size).toBe(0);
  });

  it('refuses a malformed placeholder frame instead of passing it on', async () => {
    const socketPath = await start({ placeholders: new SecretPlaceholderRegistry() });
    await expect(
      issueSecretPlaceholder({
        socketPath,
        request: { ...request, ttlSeconds: 0 },
        source,
      }),
    ).rejects.toBeInstanceOf(SecretPlaceholderRefusedError);
  });

  it('refuses an issue whose peer was rebound while its value was resolving', async () => {
    let project: string | undefined = 'project-1';
    const placeholders = new SecretPlaceholderRegistry();
    root = await mkdtemp(join(tmpdir(), 'vsp-'));
    const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
    safe = await startSecretHttpServer({
      socketPath,
      resolveSecret: async () => {
        project = undefined;
        return Buffer.from('sk_live_value');
      },
      placeholders: () => placeholders,
      placeholderPeerProject: () => project,
    });
    await expect(issueSecretPlaceholder({ socketPath, request, source })).rejects.toBeInstanceOf(
      SecretPlaceholderRefusedError,
    );
    expect(placeholders.size).toBe(0);
  });

  it('reports a Doppler failure with its phase', async () => {
    const socketPath = await start({
      placeholders: new SecretPlaceholderRegistry(),
      resolve: () =>
        Promise.reject(new DopplerSecretResolutionError('failed', 'Doppler response status', 403)),
    });
    const failure = issueSecretPlaceholder({ socketPath, request, source });
    await expect(failure).rejects.toBeInstanceOf(DopplerSecretResolutionError);
    await expect(failure).rejects.toMatchObject({
      phase: 'Doppler response status',
      httpStatus: 403,
    });
  });

  // A value this short, redacted from every response, would mangle unrelated bytes.
  it('refuses a value too short to redact safely', async () => {
    const socketPath = await start({
      placeholders: new SecretPlaceholderRegistry(),
      resolve: async () => Buffer.alloc(PLACEHOLDER_VALUE_MIN_BYTES - 1, 0x61),
    });
    await expect(issueSecretPlaceholder({ socketPath, request, source })).rejects.toBeInstanceOf(
      SecretPlaceholderRefusedError,
    );
  });

  it('refuses an oversized value and a malformed source', async () => {
    const placeholders = new SecretPlaceholderRegistry();
    const socketPath = await start({
      placeholders,
      resolve: async () => new Uint8Array(PLACEHOLDER_VALUE_BYTES + 1).fill(0x61),
    });
    await expect(issueSecretPlaceholder({ socketPath, request, source })).rejects.toBeInstanceOf(
      SecretPlaceholderRefusedError,
    );
    await expect(
      issueSecretPlaceholder({
        socketPath,
        request,
        source: { ...source, extra: true } as unknown as typeof source,
      }),
    ).rejects.toBeInstanceOf(SecretPlaceholderRefusedError);
    expect(placeholders.size).toBe(0);
  });
});

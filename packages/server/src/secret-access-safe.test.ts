import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  RestrictedHttpJsonRejectedError,
  SecretSafeOutdatedError,
  SecretSafeUnavailableError,
  startSecretHttpServer,
  type SecretHttpServer,
} from '@verity/vault';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DopplerSecretResolutionError } from './doppler-secret-resolver.js';
import { createBrokeredHttpTool } from './brokered-http-tool.js';
import { createSecretAccess } from './secret-access.js';
import { createInMemorySecretAuditLog } from './secret-audit-log.js';

const binding = {
  id: 'default',
  connectionId: 'conn-1',
  isDefault: true,
  dopplerProject: 'acme-api',
  dopplerConfig: 'prod',
};
const request = {
  method: 'GET',
  url: 'https://api.example.com/v1/items',
  secretAlias: 'API_TOKEN',
  auth: { header: 'authorization', scheme: 'Bearer' },
} as const;

let root: string | undefined;
let safe: SecretHttpServer | undefined;
let oldSafe: Server | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await safe?.close();
  safe = undefined;
  await new Promise<void>((resolve) => (oldSafe ? oldSafe.close(() => resolve()) : resolve()));
  oldSafe = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

function access(socketPath: string | undefined) {
  const decrypted: Uint8Array[] = [];
  const secretAccess = createSecretAccess(
    async (userId, projectId, connectionId, scope) => {
      expect({ userId, projectId, connectionId, scope }).toMatchObject({
        userId: 'user-1',
        projectId: 'project-1',
        connectionId: 'conn-1',
        scope: { dopplerProject: 'acme-api', dopplerConfig: 'prod', secretName: 'API_TOKEN' },
      });
      const token = Buffer.from('dp.st.prod.person-token');
      decrypted.push(token);
      return token;
    },
    async () => 'user-1',
    createInMemorySecretAuditLog(),
    socketPath,
  );
  return { secretAccess, decrypted };
}

const call = (consumeApproval: (hash: string) => Promise<boolean>) => ({
  request,
  projectId: 'project-1',
  sessionId: 'session-1',
  turnId: 'turn-1',
  bindings: [binding],
  consumeApproval,
});

describe('brokered HTTP through the Safe service', () => {
  it('hands the person token to the Safe and commits the approval when it is ready', async () => {
    root = await mkdtemp(join(tmpdir(), 'vsa-'));
    const socketPath = join(root, 'secret-http.sock');
    const tokensSeen: string[] = [];
    safe = await startSecretHttpServer({
      socketPath,
      resolveSecret: async (source) => {
        tokensSeen.push(source.token);
        return Buffer.from('secret-value-marker');
      },
      transport: async (input) => {
        await input.authorizeRequest();
        return { status: 200, body: JSON.stringify({ token: 'secret-value-marker' }) };
      },
    });
    const { secretAccess, decrypted } = access(socketPath);
    const approvals: string[] = [];
    const result = await secretAccess.useHttp(
      call(async (hash) => {
        approvals.push(hash);
        return true;
      }),
    );
    expect(tokensSeen).toEqual(['dp.st.prod.person-token']);
    expect(approvals).toHaveLength(1);
    expect(result.status).toBe(200);
    expect(JSON.stringify(result)).not.toContain('secret-value-marker');
    // The decrypted token buffer is wiped once handed over; the JSON frame's string
    // copy cannot be, which secret-access.ts records as an accepted exposure.
    expect(decrypted.every((token) => token.every((byte) => byte === 0))).toBe(true);
  });

  it('still audits the use once the approval is committed, naming secret and host', async () => {
    root = await mkdtemp(join(tmpdir(), 'vsa-'));
    const socketPath = join(root, 'secret-http.sock');
    safe = await startSecretHttpServer({
      socketPath,
      resolveSecret: async () => Buffer.from('secret-value-marker'),
      transport: async (input) => {
        await input.authorizeRequest();
        return { status: 204, body: null };
      },
    });
    const audit = createInMemorySecretAuditLog();
    const tool = createBrokeredHttpTool({
      getProjectBindings: async () => [binding],
      secretAccess: createSecretAccess(
        async () => Buffer.from('dp.st.prod.person-token'),
        async () => 'user-1',
        audit,
        socketPath,
      ),
      consumeApproval: async () => true,
    });
    await tool('project-1', 'session-1', 'turn-1', {
      id: 'call-1',
      name: 'verity_http_request',
      input: request,
    });
    const events = await audit.query({ projectId: 'project-1' });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'secret_used',
      usage: { references: ['API_TOKEN'], delivery: 'http', targetHost: 'api.example.com' },
    });
  });

  // No silent fallback: without the Safe no secret value is resolved in the Server,
  // and the agent is told which part is missing.
  it.each([
    ['no gateway is configured', () => undefined],
    ['the gateway offers no socket', () => join(root!, 'secret-http.sock')],
  ])('fails with a Safe connection error when %s', async (_case, socketPath) => {
    root = await mkdtemp(join(tmpdir(), 'vsa-'));
    const { secretAccess } = access(socketPath());
    let asked = false;
    const failure = secretAccess.useHttp(call(async () => (asked = true)));
    await expect(failure).rejects.toBeInstanceOf(SecretSafeUnavailableError);
    await expect(failure).rejects.toBeInstanceOf(DopplerSecretResolutionError);
    await expect(failure).rejects.toMatchObject({ phase: 'Secret Safe connection' });
    expect(asked).toBe(false);
  });

  it('rejects an invalid request before decrypting any token', async () => {
    const { secretAccess, decrypted } = access(undefined);
    await expect(
      secretAccess.useHttp({
        ...call(async () => true),
        request: { ...request, url: 'http://api.example.com/v1/items' },
      }),
    ).rejects.toBeInstanceOf(RestrictedHttpJsonRejectedError);
    expect(decrypted).toEqual([]);
  });
});

/** A Safe from the release before `status`: it rejects every frame it does not know. */
async function startOldSafe(socketPath: string): Promise<void> {
  const server = createServer((socket) => {
    socket.once('data', () => socket.end('{"type":"error","kind":"rejected"}\n'));
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  oldSafe = server;
}

const releaseInput = {
  projectId: 'project-1',
  reference: 'API_TOKEN',
  person: { sessionId: 'session-1', turnId: 'turn-1' },
};

describe('secret release through the Safe service', () => {
  it('fetches the value in the Safe with the person token and wipes the decrypted copy', async () => {
    root = await mkdtemp(join(tmpdir(), 'vsa-'));
    const socketPath = join(root, 'secret-http.sock');
    const seen: unknown[] = [];
    safe = await startSecretHttpServer({
      socketPath,
      resolveSecret: async (source) => {
        seen.push(source);
        return Buffer.from('secret-value-marker');
      },
    });
    const { secretAccess, decrypted } = access(socketPath);
    const value = await secretAccess.release([binding], releaseInput);
    expect(Buffer.from(value).toString('utf8')).toBe('secret-value-marker');
    expect(seen).toEqual([
      {
        projectId: 'project-1',
        dopplerProject: 'acme-api',
        dopplerConfig: 'prod',
        secretName: 'API_TOKEN',
        token: 'dp.st.prod.person-token',
      },
    ]);
    expect(decrypted.every((token) => token.every((byte) => byte === 0))).toBe(true);
  });

  // The agent-facing message is built from the phase; losing it in transit would turn a
  // revoked Doppler token into an unexplained failure of the trusted CLI.
  it('keeps the Doppler failure phase the Safe reports', async () => {
    root = await mkdtemp(join(tmpdir(), 'vsa-'));
    const socketPath = join(root, 'secret-http.sock');
    safe = await startSecretHttpServer({
      socketPath,
      resolveSecret: async () => {
        throw new DopplerSecretResolutionError(
          'Secret resolution failed during Doppler authentication (HTTP 401). No secret value was exposed.',
          'Doppler authentication',
          401,
          'project-settings@v1',
        );
      },
    });
    const { secretAccess } = access(socketPath);
    await expect(secretAccess.release([binding], releaseInput)).rejects.toMatchObject({
      name: 'DopplerSecretResolutionError',
      phase: 'Doppler authentication',
      httpStatus: 401,
      projectConfiguration: 'project-settings@v1',
      message:
        'Secret resolution failed during Doppler authentication (HTTP 401), project ' +
        'configuration `project-settings@v1`. No secret value was exposed.',
    });
  });

  // No silent fallback, and nothing decrypted for a Safe that cannot do the work.
  it.each([
    ['release', (a: ReturnType<typeof access>) => a.secretAccess.release([binding], releaseInput)],
    ['use-http', (a: ReturnType<typeof access>) => a.secretAccess.useHttp(call(async () => true))],
  ] as const)('refuses %s against a Safe from an older release', async (operation, run) => {
    root = await mkdtemp(join(tmpdir(), 'vsa-'));
    const socketPath = join(root, 'secret-http.sock');
    await startOldSafe(socketPath);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const subject = access(socketPath);
    const failure = run(subject);
    await expect(failure).rejects.toBeInstanceOf(SecretSafeOutdatedError);
    await expect(failure).rejects.toMatchObject({ phase: 'Secret Safe connection' });
    expect(subject.decrypted).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(
        `does not offer \`${operation}\`; update the agent gateway container`,
      ),
    );
  });

  it('fails release with a Safe connection error when no gateway is configured', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const subject = access(undefined);
    await expect(subject.secretAccess.release([binding], releaseInput)).rejects.toBeInstanceOf(
      SecretSafeUnavailableError,
    );
    expect(subject.decrypted).toEqual([]);
  });
});

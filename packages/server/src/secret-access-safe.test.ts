import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  RestrictedHttpJsonRejectedError,
  SecretSafeUnavailableError,
  startSecretHttpServer,
  type SecretHttpServer,
} from '@verity/vault';
import { afterEach, describe, expect, it } from 'vitest';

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
afterEach(async () => {
  await safe?.close();
  safe = undefined;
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

import { createLocalSecretAccess } from './secret-access.js';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createBrokeredHttpTool } from './brokered-http-tool.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  await ctx.store.upsertProject({
    id: 'project-1',
    owner: 'acme',
    repo: 'app',
    containerName: 'verity-acme-app',
    state: 'active',
  });
  await ctx.store.createSession({
    sessionId: 'session-1',
    worktree: '/tmp/brokered-http-tool',
    model: 'codex/default',
    projectId: 'project-1',
  });
});
afterEach(async () => truncateAll(ctx.db));
afterAll(async () => ctx.close());

describe('brokered HTTP tool integration', () => {
  it('bounds the complete serialized relay result for escape-heavy bodies', async () => {
    const brokeredTool = createBrokeredHttpTool({
      getProjectBindings: async () => [
        {
          id: 'default',
          connectionId: 'conn',
          isDefault: true,
          dopplerProject: 'acme-api',
          dopplerConfig: 'prod',
        },
      ],
      secretAccess: createLocalSecretAccess(async () => Buffer.from('doppler-secret-marker')),
      consumeApproval: async () => true,
      transport: async (input) => {
        await input.authorizeRequest();
        return { status: 200, body: JSON.stringify('"\\'.repeat(100_000)) };
      },
    });
    const result = await brokeredTool('project-1', 'session-1', 'turn-1', {
      id: 'call-large',
      name: 'verity_http_request',
      input: {
        method: 'GET',
        url: 'https://api.example.com/v1/large',
        secretAlias: 'API_TOKEN',
        auth: { header: 'authorization', scheme: 'Bearer' },
      },
    });
    expect(result.truncated).toBe(true);
    expect(result.body).toBeNull();
    expect(result.note).toBe('body withheld (truncated)');
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(32 * 1024);
  });
  it('audits a use only after its approval is consumed, naming the secret and host', async () => {
    const uses: unknown[] = [];
    const run = (consumed: boolean) =>
      createBrokeredHttpTool({
        getProjectBindings: async () => [
          {
            id: 'default',
            connectionId: 'conn',
            isDefault: true,
            dopplerProject: 'acme-api',
            dopplerConfig: 'prod',
          },
        ],
        secretAccess: createLocalSecretAccess(
          async () => Buffer.from('doppler-secret-marker'),
          async (use) => {
            uses.push(use);
          },
        ),
        consumeApproval: async () => consumed,
        transport: async (input) => {
          await input.authorizeRequest();
          return { status: 200, body: '{}' };
        },
      })('project-1', 'session-1', 'turn-1', {
        id: `call-${String(consumed)}`,
        name: 'verity_http_request',
        input: {
          method: 'GET',
          url: 'https://api.example.com/v1/items',
          secretAlias: 'API_TOKEN',
          auth: { header: 'authorization', scheme: 'Bearer' },
        },
      });
    // A refused approval must not leave a record claiming the secret was released.
    await run(false).catch(() => undefined);
    expect(uses).toEqual([]);
    await run(true);
    expect(uses).toEqual([
      {
        projectId: 'project-1',
        person: { sessionId: 'session-1', turnId: 'turn-1' },
        references: ['API_TOKEN'],
        delivery: 'http',
        targetHost: 'api.example.com',
        // The sources it was resolved against, so built-in secrets are recorded too.
        sources: expect.any(Array),
      },
    ]);
  });

  it('refuses a host outside the secret destinations, also after the card', async () => {
    // ADR 0036: the gateway refuses before the card; the tool checks again at use, so a
    // destination removed while the card was open still stops the request.
    let allowed = ['api.example.com'];
    const sent: string[] = [];
    const refusals: string[] = [];
    const tool = createBrokeredHttpTool({
      getProjectBindings: async () => [
        {
          id: 'default',
          connectionId: 'conn',
          isDefault: true,
          dopplerProject: 'acme-api',
          dopplerConfig: 'prod',
        },
      ],
      secretAccess: createLocalSecretAccess(async () => Buffer.from('doppler-secret-marker')),
      consumeApproval: async () => true,
      destinations: {
        assertHost: async (_sources, _references, host) => {
          if (!allowed.includes(host)) {
            refusals.push(host);
            throw new Error(`refused ${host}`);
          }
          return new Map();
        },
      },
      transport: async (input) => {
        // A manager removes the destination while the request waits for its approval.
        if (input.hostname === 'api.example.com') allowed = ['other.example.com'];
        await input.authorizeRequest();
        sent.push('sent');
        return { status: 200, body: '{}' };
      },
    });
    const call = (url: string) =>
      tool('project-1', 'session-1', 'turn-1', {
        id: `call-${url}`,
        name: 'verity_http_request',
        input: {
          method: 'GET',
          url,
          secretAlias: 'API_TOKEN',
          auth: { header: 'authorization', scheme: 'Bearer' },
        },
      });
    await expect(call('https://evil.example.com/v1')).rejects.toThrow('refused evil.example.com');
    // The local transport reports its own refusal; what matters is why and that nothing left.
    await expect(call('https://api.example.com/v1')).rejects.toThrow();
    expect(refusals).toEqual(['evil.example.com', 'api.example.com']);
    expect(sent).toEqual([]);
  });

  it('passes the statement a device signed for the card on to the Safe (ADR 0038)', async () => {
    const seen: unknown[] = [];
    const tool = createBrokeredHttpTool({
      getProjectBindings: async () => [
        {
          id: 'default',
          connectionId: 'conn',
          isDefault: true,
          dopplerProject: 'acme-api',
          dopplerConfig: 'prod',
        },
      ],
      secretAccess: {
        useHttp: async (input) => {
          seen.push(input.deviceApproval);
          return { status: 204, body: null };
        },
        recordUse: undefined,
      },
      consumeApproval: async () => true,
    });
    const deviceApproval = { signature: 'signed' } as never;
    await tool('project-1', 'session-1', 'turn-1', {
      id: 'call-signed',
      name: 'verity_http_request',
      input: {
        method: 'GET',
        url: 'https://api.example.com/v1/items',
        secretAlias: 'API_TOKEN',
        auth: { header: 'authorization', scheme: 'Bearer' },
      },
      deviceApproval,
    });
    expect(seen).toEqual([deviceApproval]);
  });
});

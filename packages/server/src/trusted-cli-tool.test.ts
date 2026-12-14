import { createLocalSecretAccess } from './secret-access.js';
import { NO_SECRET_PLACEHOLDERS } from './trusted-cli-placeholders.js';
import { NO_SECRET_DESTINATIONS } from './secret-destination-policy.js';
import { describe, expect, it, vi } from 'vitest';

import type { BrokeredDopplerBinding } from './brokered-doppler-binding.js';
import { referencedSnapshot } from './brokered-http-tool.js';
import { createTrustedCliTool } from './trusted-cli-tool.js';

describe('trusted CLI tool', () => {
  it('consumes approval before resolving and zeroizes resolved bytes', async () => {
    const secret = Buffer.from('private-key-marker');
    const order: string[] = [];
    const tool = createTrustedCliTool({
      placeholders: NO_SECRET_PLACEHOLDERS,
      destinations: NO_SECRET_DESTINATIONS,
      getProjectBindings: async () => [
        {
          id: 'default',
          connectionId: 'conn',
          isDefault: true,
          dopplerProject: 'acme',
          dopplerConfig: 'prod',
        },
      ],
      consumeApproval: async () => {
        order.push('consume');
        return true;
      },
      secretAccess: createLocalSecretAccess(async () => {
        order.push('resolve');
        return secret;
      }),
    });
    const execute = vi.fn(
      async (input: { secrets: readonly { env: string; secret: string }[] }) => {
        order.push('execute');
        expect(input.secrets.map((entry) => [entry.env, entry.secret])).toEqual([
          ['ASC_PRIVATE_KEY', 'private-key-marker'],
        ]);
        return { exitCode: 0, stdout: 'uploaded', stderr: '' };
      },
    );

    await expect(
      tool(
        'project-1',
        'session-1',
        'turn-1',
        {
          id: 'call-1',
          name: 'verity_secret_run',
          input: {
            secrets: [{ secretAlias: 'APP_STORE_CONNECT_PRIVATE_KEY', env: 'ASC_PRIVATE_KEY' }],
            command: ['/usr/local/bin/fastlane', 'deliver'],
          },
        },
        execute,
      ),
    ).resolves.toEqual({ exitCode: 0, stdout: 'uploaded', stderr: '' });
    expect(order).toEqual(['consume', 'resolve', 'execute']);
    expect(secret.every((byte) => byte === 0)).toBe(true);
  });

  it('resolves every alias before executing and zeroizes all of them', async () => {
    const resolved = new Map([
      // Stands in for the .p8 private key. Deliberately not PEM-shaped: a
      // secret-shaped literal in source is what the commit scanner exists to
      // stop, and nothing here depends on the bytes looking like a key.
      ['ASC_API_KEY_P8', Buffer.from('p8-key-marker')],
      ['ASC_API_KEY_ID', Buffer.from('ABCD1234')],
      ['ASC_API_ISSUER_ID', Buffer.from('69a6de70-issuer')],
    ]);
    const tool = createTrustedCliTool({
      placeholders: NO_SECRET_PLACEHOLDERS,
      destinations: NO_SECRET_DESTINATIONS,
      getProjectBindings: async () => [
        {
          id: 'default',
          connectionId: 'conn',
          isDefault: true,
          dopplerProject: 'acme',
          dopplerConfig: 'prod',
        },
      ],
      consumeApproval: async () => true,
      secretAccess: createLocalSecretAccess(async ({ secretName }) => {
        const secret = resolved.get(secretName);
        if (secret === undefined) throw new Error(`unexpected alias ${secretName}`);
        return secret;
      }),
    });
    const execute = vi.fn(
      async (input: {
        secrets: readonly { env: string; injection?: 'env' | 'file'; secret: string }[];
      }) => {
        expect(input.secrets.map((entry) => [entry.env, entry.injection, entry.secret])).toEqual([
          ['ASC_KEY_FILE', 'file', 'cDgta2V5LW1hcmtlcg=='],
          ['ASC_KEY_ID', undefined, 'ABCD1234'],
          ['ASC_ISSUER_ID', undefined, '69a6de70-issuer'],
        ]);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    );

    await tool(
      'project-1',
      'session-1',
      'turn-1',
      {
        id: 'call-1',
        name: 'verity_secret_run',
        input: {
          secrets: [
            { secretAlias: 'ASC_API_KEY_P8', env: 'ASC_KEY_FILE', injection: 'file' },
            { secretAlias: 'ASC_API_KEY_ID', env: 'ASC_KEY_ID' },
            { secretAlias: 'ASC_API_ISSUER_ID', env: 'ASC_ISSUER_ID' },
          ],
          command: ['/usr/local/bin/fastlane', 'deliver'],
        },
      },
      execute,
    );
    expect(execute).toHaveBeenCalledTimes(1);
    for (const secret of resolved.values()) {
      expect(secret.every((byte) => byte === 0)).toBe(true);
    }
  });

  it('never starts the command when a later alias fails to resolve', async () => {
    const first = Buffer.from('first-secret');
    const execute = vi.fn();
    const tool = createTrustedCliTool({
      placeholders: NO_SECRET_PLACEHOLDERS,
      destinations: NO_SECRET_DESTINATIONS,
      getProjectBindings: async () => [
        {
          id: 'default',
          connectionId: 'conn',
          isDefault: true,
          dopplerProject: 'acme',
          dopplerConfig: 'prod',
        },
      ],
      consumeApproval: async () => true,
      secretAccess: createLocalSecretAccess(async ({ secretName }) => {
        if (secretName === 'FIRST') return first;
        // A binary secret cannot be injected into an environment.
        return Uint8Array.from([0xff, 0xfe]);
      }),
    });

    await expect(
      tool(
        'project-1',
        'session-1',
        'turn-1',
        {
          id: 'call-1',
          name: 'verity_secret_run',
          input: {
            secrets: [
              { secretAlias: 'FIRST', env: 'FIRST' },
              { secretAlias: 'SECOND', env: 'SECOND' },
            ],
            command: ['/usr/bin/env'],
          },
        },
        execute,
      ),
    ).rejects.toThrow(/SECOND is not valid UTF-8/u);
    expect(execute).not.toHaveBeenCalled();
    expect(first.every((byte) => byte === 0)).toBe(true);
  });

  it('does not resolve or execute after a replayed approval fence', async () => {
    const resolveSecret = vi.fn();
    const execute = vi.fn();
    const tool = createTrustedCliTool({
      placeholders: NO_SECRET_PLACEHOLDERS,
      destinations: NO_SECRET_DESTINATIONS,
      getProjectBindings: async () => [
        {
          id: 'default',
          connectionId: 'conn',
          isDefault: true,
          dopplerProject: 'acme',
          dopplerConfig: 'prod',
        },
      ],
      consumeApproval: async () => false,
      secretAccess: createLocalSecretAccess(resolveSecret),
    });
    await expect(
      tool(
        'project-1',
        'session-1',
        'turn-1',
        {
          id: 'call-1',
          name: 'verity_secret_run',
          input: {
            secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY' }],
            command: ['/usr/bin/env'],
          },
        },
        execute,
      ),
    ).rejects.toThrow(/already consumed/u);
    expect(resolveSecret).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  // ADR 0031: each reference reads its own binding with that binding's connection,
  // and an approval is bound to the bindings the call reads, not to the project.
  describe('several Doppler bindings', () => {
    const portal = {
      id: 'b1',
      connectionId: 'platform',
      isDefault: true,
      dopplerProject: 'portal',
      dopplerConfig: 'prd',
    };
    const billing = {
      id: 'b2',
      connectionId: 'payments',
      isDefault: false,
      dopplerProject: 'billing',
      dopplerConfig: 'dev',
    };
    const input = {
      secrets: [
        { secretAlias: 'API_KEY', env: 'PORTAL_KEY' },
        { secretAlias: 'billing/dev/API_KEY', env: 'BILLING_KEY' },
      ],
      command: ['/usr/bin/printenv'],
    };
    const call = (approvedBinding: BrokeredDopplerBinding) => ({
      id: 'call-1',
      name: 'verity_secret_run' as const,
      input,
      approvedBinding,
    });
    // Neither secret has destinations, so the gateway approves both as plaintext.
    const references = input.secrets.map(({ secretAlias }) => secretAlias);
    const approved = referencedSnapshot([portal, billing], references, references);

    it('resolves every reference in its own binding with its own connection', async () => {
      let bindings = [portal, billing];
      const resolveSecret = vi.fn(async (request: { connectionId: string }) =>
        Buffer.from(`value-from-${request.connectionId}`),
      );
      const tool = createTrustedCliTool({
        placeholders: NO_SECRET_PLACEHOLDERS,
        destinations: NO_SECRET_DESTINATIONS,
        requireApprovalBinding: true,
        getProjectBindings: async () => bindings,
        consumeApproval: async () => {
          // A binding the call does not read changes nothing for it.
          bindings = [...bindings, { ...billing, id: 'b3', dopplerConfig: 'stg' }];
          return true;
        },
        secretAccess: createLocalSecretAccess(resolveSecret),
      });
      const execute = vi.fn(
        async (run: { secrets: readonly { env: string; secret: string }[] }) => {
          expect(run.secrets.map((entry) => [entry.env, entry.secret])).toEqual([
            ['PORTAL_KEY', 'value-from-platform'],
            ['BILLING_KEY', 'value-from-payments'],
          ]);
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      );
      await tool('project-1', 'session-1', 'turn-1', call(approved), execute);
      expect(resolveSecret.mock.calls.map(([request]) => request)).toEqual([
        expect.objectContaining({
          connectionId: 'platform',
          dopplerProject: 'portal',
          dopplerConfig: 'prd',
          secretName: 'API_KEY',
        }),
        expect.objectContaining({
          connectionId: 'payments',
          dopplerProject: 'billing',
          dopplerConfig: 'dev',
          secretName: 'API_KEY',
        }),
      ]);
      expect(execute).toHaveBeenCalledOnce();
    });

    it('refuses the call when a binding it reads moved to another connection', async () => {
      const resolveSecret = vi.fn(async () => Buffer.from('value'));
      const tool = createTrustedCliTool({
        placeholders: NO_SECRET_PLACEHOLDERS,
        destinations: NO_SECRET_DESTINATIONS,
        requireApprovalBinding: true,
        getProjectBindings: async () => [portal, { ...billing, connectionId: 'platform' }],
        consumeApproval: async () => true,
        secretAccess: createLocalSecretAccess(resolveSecret),
      });
      const execute = vi.fn();
      await expect(
        tool('project-1', 'session-1', 'turn-1', call(approved), execute),
      ).rejects.toThrow(/changed after approval/u);
      expect(resolveSecret).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    });
  });
});

describe('trusted CLI tool auditing', () => {
  const run = (recordUse: Parameters<typeof createLocalSecretAccess>[1], order: string[]) =>
    createTrustedCliTool({
      placeholders: NO_SECRET_PLACEHOLDERS,
      destinations: NO_SECRET_DESTINATIONS,
      getProjectBindings: async () => [
        {
          id: 'default',
          connectionId: 'conn',
          isDefault: true,
          dopplerProject: 'acme',
          dopplerConfig: 'prod',
        },
      ],
      consumeApproval: async () => true,
      secretAccess: createLocalSecretAccess(
        async () => Buffer.from('private-key-marker'),
        recordUse,
      ),
    })(
      'project-1',
      'session-1',
      'turn-1',
      {
        id: 'call-audit',
        name: 'verity_secret_run',
        input: {
          secrets: [{ secretAlias: 'APP_STORE_CONNECT_PRIVATE_KEY', env: 'ASC_PRIVATE_KEY' }],
          command: ['/usr/local/bin/fastlane', 'deliver'],
        },
      },
      async () => {
        order.push('execute');
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    );

  it('records the use before the command runs', async () => {
    const order: string[] = [];
    const uses: unknown[] = [];
    await run(async (use) => {
      order.push('record');
      uses.push(use);
    }, order);
    expect(order).toEqual(['record', 'execute']);
    expect(uses).toEqual([
      {
        projectId: 'project-1',
        person: { sessionId: 'session-1', turnId: 'turn-1' },
        references: ['APP_STORE_CONNECT_PRIVATE_KEY'],
        delivery: 'cli',
        // The sources it was resolved against, so built-in secrets are recorded too.
        sources: expect.any(Array),
      },
    ]);
  });

  it('never runs the command when the record cannot be written', async () => {
    const order: string[] = [];
    await expect(
      run(async () => {
        throw new Error('audit unavailable');
      }, order),
    ).rejects.toThrow();
    expect(order).toEqual([]);
  });
});

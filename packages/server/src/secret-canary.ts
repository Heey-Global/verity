import { secretHttpSocketPath, startSecretHttpServer } from '@verity/vault';

import { createSafeKeyring, sealForSafe } from '@verity/vault/testing';
import { BUILTIN_SOURCE_PREFIX, type ProjectSecretSource } from './doppler-secret-reference.js';
import {
  createSafeStorageClient,
  createSecretAccess,
  type BuiltinSecretReader,
} from './secret-access.js';
import { createInMemorySecretAuditLog } from './secret-audit-log.js';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { BrokeredToolCall } from './brokered-http-tool.js';

import { createBrokeredHttpTool } from './brokered-http-tool.js';
import { NO_SECRET_PLACEHOLDERS } from './trusted-cli-placeholders.js';
import { NO_SECRET_DESTINATIONS } from './secret-destination-policy.js';
import { createTrustedCliTool } from './trusted-cli-tool.js';

const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (value === undefined || value.length === 0) throw new Error(`missing ${name}`);
  return value;
};

type ExecuteCanary = Parameters<ReturnType<typeof createTrustedCliTool>>[4];

/** Both canaries use the same Safe socket, request policy and hash checks. */
export async function verifySecretCanary(
  builtin: boolean,
  secretDir: string,
  envHashProjectPath: string,
  execute: ExecuteCanary,
): Promise<void> {
  const secretAlias = builtin ? 'CANARY_KEY' : required('VERITY_SECRET_CANARY_ALIAS');
  const value = builtin ? randomBytes(32).toString('hex') : undefined;
  const sha256 = (value: string | Uint8Array): string =>
    createHash('sha256').update(value).digest('hex');
  const expectedHash =
    value === undefined ? required('VERITY_SECRET_CANARY_SHA256') : sha256(value);
  const envHashEntryPath = resolve(envHashProjectPath);
  const envHashEntrySha256 = sha256(await readFile(envHashEntryPath));
  // A directory of its own: the Safe restricts its socket directory to its owner, while
  // the runtime directory is shared with the agent user.
  const safeDir = await mkdtemp(join(tmpdir(), 'verity-secret-canary-safe-'));
  const safeSocketPath = secretHttpSocketPath(join(safeDir, 'control.sock'));
  const rejectDoppler = (): never => {
    throw new Error('Doppler was requested for a built-in secret');
  };
  const safe = await startSecretHttpServer({
    socketPath: safeSocketPath,
    ...(builtin
      ? {
          keyring: createSafeKeyring(randomBytes(32)),
          releaseLogPath: join(safeDir, 'releases.json'),
          approvalStatePath: join(safeDir, 'approvals.json'),
          resolveSecret: rejectDoppler,
        }
      : {}),
    transport: async (request) => {
      await request.authorizeRequest();
      const authorization = request.headers.authorization;
      if (
        authorization === undefined ||
        !authorization.startsWith('Bearer ') ||
        sha256(authorization.slice('Bearer '.length)) !== expectedHash
      ) {
        throw new Error('HTTP canary hash mismatch');
      }
      return { status: 204, body: null };
    },
  });
  try {
    let binding: ProjectSecretSource;
    let readBuiltin: BuiltinSecretReader | undefined;
    if (value !== undefined) {
      const storage = createSafeStorageClient(safeSocketPath);
      const key = await storage.importKey();
      const projectId = 'canary-project';
      const secretId = 'sec_canary';
      const owner = { kind: 'project', projectId } as const;
      const version = 1;
      const identity = { projectId, name: secretAlias, owner, version };
      const input = { ...identity, secretId, importKeyId: key.keyId };
      const { ownerKey, sealed } = await storage.importValue({
        binding: input,
        envelope: sealForSafe(key.publicKey, input, Buffer.from(value)),
      });
      binding = {
        storage: 'builtin',
        id: BUILTIN_SOURCE_PREFIX + secretId,
        secretId,
        name: secretAlias,
        version,
        usable: true,
      };
      readBuiltin = (request) => {
        if (
          request.projectId !== projectId ||
          request.name !== secretAlias ||
          request.secretId !== secretId ||
          request.version !== version
        )
          throw new Error('wrong built-in canary identity');
        return Promise.resolve({ ownerKey, secret: { ...identity, id: secretId, ...sealed } });
      };
    } else {
      binding = {
        id: 'canary',
        connectionId: 'canary',
        dopplerProject: required('VERITY_SECRET_CANARY_DOPPLER_PROJECT'),
        dopplerConfig: required('VERITY_SECRET_CANARY_DOPPLER_CONFIG'),
        isDefault: true,
      };
    }
    const secretAccess = createSecretAccess(
      builtin
        ? rejectDoppler
        : () =>
            Promise.resolve(Buffer.from(required('VERITY_SECRET_CANARY_DOPPLER_TOKEN'), 'utf8')),
      () => Promise.resolve('canary-user'),
      createInMemorySecretAuditLog(),
      safeSocketPath,
      readBuiltin,
    );

    const httpTool = createBrokeredHttpTool({
      getProjectBindings: () => Promise.resolve([binding]),
      secretAccess,
      consumeApproval: () => Promise.resolve(true),
    });

    const cliTool = createTrustedCliTool({
      getProjectBindings: () => Promise.resolve([binding]),
      secretAccess,
      // The canary binding has no destinations, so its value is released as before.
      placeholders: NO_SECRET_PLACEHOLDERS,
      destinations: NO_SECRET_DESTINATIONS,
      consumeApproval: () => Promise.resolve(true),
    });
    const httpCall: BrokeredToolCall = {
      id: 'canary-http',
      name: 'verity_http_request',
      input: {
        method: 'GET',
        url: 'https://canary.invalid/health',
        secretAlias,
        auth: { header: 'authorization', scheme: 'Bearer' },
      },
    };
    const cliCall = (id: string, injection: 'env' | 'file'): BrokeredToolCall => ({
      id,
      name: 'verity_secret_run',
      input: {
        command:
          injection === 'env'
            ? ['/usr/lib/verity-canary/node', envHashEntryPath]
            : ['/usr/bin/sha256sum', join(secretDir, id, 'CANARY_FILE')],
        ...(injection === 'env'
          ? {
              entryScript: {
                path: envHashEntryPath,
                projectPath: envHashProjectPath,
                sha256: envHashEntrySha256,
                loading: 'isolated',
              },
            }
          : {}),
        secrets: [{ secretAlias, env: `CANARY_${injection.toUpperCase()}`, injection }],
      },
    });

    const [http, env, file] = await Promise.all([
      httpTool('canary-project', 'canary-session', 'canary-turn', httpCall),
      cliTool(
        'canary-project',
        'canary-session',
        'canary-turn',
        cliCall('canary-env', 'env'),
        execute,
      ),
      cliTool(
        'canary-project',
        'canary-session',
        'canary-turn',
        cliCall('canary-file', 'file'),
        execute,
      ),
    ]);
    if (http.status !== 204) throw new Error(`HTTP canary returned status ${http.status}`);
    for (const [channel, result] of [
      ['env', env],
      ['file', file],
    ] as const) {
      // The child's output may contain credentials. Only report fixed categories.
      if (result.exitCode !== 0) {
        const cause = [
          'EACCES',
          'ENOENT',
          'ERR_MODULE_NOT_FOUND',
          'Permission denied',
          'Operation not permitted',
          'SyntaxError',
          'Assertion failed',
        ].find((label) => result.stderr.includes(label));
        throw new Error(
          `${channel} canary exited with ${result.exitCode} (${cause ?? 'unknown cause'})`,
        );
      }
      const hash =
        channel === 'file' ? result.stdout.trim().split(/\s+/u)[0] : result.stdout.trim();
      if (hash !== expectedHash) throw new Error(`${channel} canary hash mismatch`);
    }
  } finally {
    await safe.close();
    await rm(safeDir, { recursive: true, force: true });
  }
}

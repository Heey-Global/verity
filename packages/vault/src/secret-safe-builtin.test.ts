import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SafeImportBinding } from '@verity/secret-contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { DopplerSecretResolutionError } from './doppler-secret-download.js';
import { RestrictedHttpJsonRejectedError } from './restricted-http-json-connector.js';
import { sealForSafe, sealForSafeHybrid } from './safe-import-test-seal.js';
import { SafeKeyringError, createSafeKeyring, type SafeKeyring } from './safe-keyring.js';
import { readSafeReleaseLog } from './safe-release-log.js';
import {
  SecretSafeOutdatedError,
  assertSecretSafeOperation,
  importSafeSecret,
  readSafeHybridImportKey,
  readSafeImportKey,
  releaseSecretValue,
  resealSafeSecret,
  secretHttpSocketPath,
  startSecretHttpServer,
  useSecretHttp,
  type BuiltinSecretSource,
  type SecretHttpServer,
} from './secret-http-service.js';

let root: string | undefined;
let server: SecretHttpServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

const upstream: { headers: Record<string, string>[] } = { headers: [] };

async function start(
  keyring: SafeKeyring | undefined,
  options: { releaseLog?: boolean } = {},
): Promise<string> {
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = await mkdtemp(join(tmpdir(), 'vsb-'));
  const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
  upstream.headers = [];
  server = await startSecretHttpServer({
    socketPath,
    keyring,
    releaseLogPath: options.releaseLog === false ? undefined : join(root, 'safe-releases.json'),
    // Built-in sources must never reach Doppler.
    resolveSecret: () => Promise.reject(new Error('Doppler was asked for a built-in secret')),
    transport: async (input) => {
      await input.authorizeRequest();
      upstream.headers.push(input.headers);
      return { status: 200, body: '{"ok":true}' };
    },
  });
  return socketPath;
}

const keyring = createSafeKeyring(new Uint8Array(32).fill(1));
const binding: SafeImportBinding = {
  projectId: 'shop',
  secretId: 'sec_1',
  name: 'MAILCHIMP_API_KEY',
  owner: { kind: 'project', projectId: 'shop' },
  version: 1,
  importKeyId: keyring.importKey.keyId,
};

/** Imports `value` as the app and the Server would, and returns the stored source. */
async function stored(socketPath: string, value: string): Promise<BuiltinSecretSource> {
  const key = await readSafeImportKey({ socketPath });
  const { ownerKey, sealed } = await importSafeSecret({
    socketPath,
    binding,
    envelope: sealForSafe(key.publicKey, binding, Buffer.from(value)),
  });
  return {
    reference: binding.name,
    storage: 'builtin',
    secret: {
      id: binding.secretId,
      projectId: binding.projectId,
      name: binding.name,
      owner: binding.owner,
      version: binding.version,
      ...sealed,
    },
    ownerKey,
  };
}

/** The same source as `release` takes it, without the request's reference. */
function forRelease(source: BuiltinSecretSource) {
  return { storage: source.storage, secret: source.secret, ownerKey: source.ownerKey };
}

describe('Safe built-in storage', () => {
  // A Server checks these before it sends anything built-in; a Safe without its master
  // key must not claim them, or the Server would send work that can only fail.
  it('offers built-in operations only with a usable master key', async () => {
    const without = await start(undefined);
    for (const operation of ['builtin', 'public-key', 'hybrid-key', 'import', 'reseal'] as const) {
      await expect(assertSecretSafeOperation(without, operation)).rejects.toBeInstanceOf(
        SecretSafeOutdatedError,
      );
    }
    await expect(readSafeImportKey({ socketPath: without })).rejects.toBeInstanceOf(
      SecretSafeOutdatedError,
    );
    await server?.close();
    const socketPath = await start(keyring);
    for (const operation of [
      'use-http',
      'release',
      'builtin',
      'public-key',
      'hybrid-key',
      'import',
      'reseal',
    ] as const) {
      await expect(assertSecretSafeOperation(socketPath, operation)).resolves.toBeUndefined();
    }
  });

  it('hands out only the public half of the import key', async () => {
    const socketPath = await start(keyring);
    expect(await readSafeImportKey({ socketPath })).toEqual(keyring.importKey);
  });

  it('stores a value the app sealed for the hybrid key (ADR 0037)', async () => {
    const socketPath = await start(keyring);
    const challenge = Buffer.concat([Buffer.from([9]), Buffer.alloc(31)]).toString('base64');
    const answer = await readSafeHybridImportKey({ socketPath, challenge });
    expect(answer).toEqual({
      key: keyring.hybridImportKey,
      proof: keyring.proveHybridImportKey(challenge),
    });
    const hybridBinding = { ...binding, importKeyId: answer.key.keyId };
    const { ownerKey, sealed } = await importSafeSecret({
      socketPath,
      binding: hybridBinding,
      envelope: sealForSafeHybrid(answer.key.publicKey, hybridBinding, Buffer.from('pq-key')),
    });
    const released = await releaseSecretValue({
      socketPath,
      projectId: 'shop',
      source: {
        storage: 'builtin',
        secret: {
          id: 'sec_1',
          projectId: 'shop',
          name: binding.name,
          owner: binding.owner,
          version: 1,
          ...sealed,
        },
        ownerKey,
      },
    });
    expect(Buffer.from(released).toString()).toBe('pq-key');
    await expect(
      readSafeHybridImportKey({ socketPath, challenge: Buffer.alloc(32).toString('base64') }),
    ).rejects.toBeInstanceOf(SafeKeyringError);
  });

  it('stores an imported value that release and brokered HTTP can use', async () => {
    const socketPath = await start(keyring);
    const source = await stored(socketPath, 'mc-live-key');
    // The stored ciphertext is not the value.
    expect(Buffer.from(source.secret.ciphertext, 'base64').toString()).not.toContain('mc-live');

    const released = await releaseSecretValue({
      socketPath,
      projectId: 'shop',
      source: forRelease(source),
    });
    expect(Buffer.from(released).toString()).toBe('mc-live-key');

    const result = await useSecretHttp({
      socketPath,
      projectId: 'shop',
      request: {
        method: 'GET',
        url: 'https://api.example.com/v1/lists',
        secretAlias: binding.name,
        auth: { header: 'authorization', scheme: 'Bearer' },
      },
      secrets: [source],
      authorize: async () => true,
    });
    expect(result.status).toBe(200);
    expect(upstream.headers[0]?.['authorization']).toBe('Bearer mc-live-key');
  });

  // Every secret of an owner shares one data key; a second import must not create another.
  it('keeps the owner key it is given', async () => {
    const socketPath = await start(keyring);
    const first = await stored(socketPath, 'one');
    const second = await importSafeSecret({
      socketPath,
      binding: { ...binding, secretId: 'sec_2' },
      envelope: sealForSafe(
        keyring.importKey.publicKey,
        { ...binding, secretId: 'sec_2' },
        Buffer.from('two'),
      ),
      ownerKey: first.ownerKey,
    });
    expect(second.ownerKey).toEqual(first.ownerKey);
    expect(second.sealed.keyId).toBe(first.ownerKey.keyId);
  });

  it('reseals from project to person and back without changing the value', async () => {
    const socketPath = await start(keyring);
    const original = await stored(socketPath, 'mc-live-key');
    const person = { kind: 'person', personId: 'user_1' } as const;
    const personal = await resealSafeSecret({
      socketPath,
      secret: original.secret,
      ownerKey: original.ownerKey,
      nextOwner: person,
    });
    const personalSecret = { ...original.secret, owner: person, version: 2, ...personal.sealed };
    expect(personal.ownerKey.keyId).not.toBe(original.ownerKey.keyId);
    expect(personal.sealed.ciphertext).not.toBe(original.secret.ciphertext);

    await expect(
      resealSafeSecret({
        socketPath,
        secret: { ...personalSecret, version: 1 },
        ownerKey: personal.ownerKey,
        nextOwner: original.secret.owner,
        nextOwnerKey: original.ownerKey,
      }),
    ).rejects.toBeInstanceOf(SafeKeyringError);

    const restored = await resealSafeSecret({
      socketPath,
      secret: personalSecret,
      ownerKey: personal.ownerKey,
      nextOwner: original.secret.owner,
      nextOwnerKey: original.ownerKey,
    });
    expect(restored.ownerKey).toEqual(original.ownerKey);
    const released = await releaseSecretValue({
      socketPath,
      projectId: 'shop',
      source: {
        ...forRelease(original),
        secret: { ...original.secret, version: 3, ...restored.sealed },
      },
    });
    expect(Buffer.from(released).toString()).toBe('mc-live-key');
  });

  it('reuses the existing project key for a new version and refuses a different project', async () => {
    const socketPath = await start(keyring);
    const source = await stored(socketPath, 'mc-live-key');
    const options = { socketPath, secret: source.secret, ownerKey: source.ownerKey };
    const next = await resealSafeSecret({ ...options, nextOwner: source.secret.owner });
    expect(next.ownerKey).toEqual(source.ownerKey);
    const released = await releaseSecretValue({
      socketPath,
      projectId: source.secret.projectId,
      source: {
        ...forRelease(source),
        secret: { ...source.secret, version: source.secret.version + 1, ...next.sealed },
      },
    });
    expect(Buffer.from(released).toString()).toBe('mc-live-key');
    await expect(
      resealSafeSecret({
        ...options,
        nextOwner: { kind: 'project', projectId: 'another-project' },
      }),
    ).rejects.toBeInstanceOf(SafeKeyringError);
  });

  it('refuses an import the Server redirected to another secret', async () => {
    const socketPath = await start(keyring);
    await expect(
      importSafeSecret({
        socketPath,
        binding: { ...binding, secretId: 'sec_other' },
        envelope: sealForSafe(keyring.importKey.publicKey, binding, Buffer.from('v')),
      }),
    ).rejects.toBeInstanceOf(SafeKeyringError);
  });

  // A ciphertext moved onto another secret's record must not be used, and the approval
  // must stay unspent: the value was never available.
  it('refuses a stored value moved to another secret before asking for approval', async () => {
    const socketPath = await start(keyring);
    const source = await stored(socketPath, 'mc-live-key');
    let asked = false;
    await expect(
      useSecretHttp({
        socketPath,
        projectId: 'shop',
        request: {
          method: 'GET',
          url: 'https://api.example.com/v1/lists',
          secretAlias: 'OTHER_KEY',
          auth: { header: 'authorization', scheme: 'Bearer' },
        },
        secrets: [
          {
            ...source,
            reference: 'OTHER_KEY',
            secret: { ...source.secret, id: 'sec_other', name: 'OTHER_KEY' },
          },
        ],
        authorize: async () => {
          asked = true;
          return true;
        },
      }),
    ).rejects.toBeInstanceOf(RestrictedHttpJsonRejectedError);
    expect(asked).toBe(false);
    expect(upstream.headers).toEqual([]);
  });

  it('refuses built-in sources on a Safe without its master key', async () => {
    const socketPath = await start(keyring);
    const source = forRelease(await stored(socketPath, 'v'));
    await server?.close();
    const without = await start(undefined);
    await expect(
      releaseSecretValue({ socketPath: without, projectId: 'shop', source }),
    ).rejects.toBeInstanceOf(DopplerSecretResolutionError);
  });

  // `release` opens whatever ciphertext the Server sends, so a compromised Server can
  // read built-in values. The Safe's own log is what shows it afterwards; a release it
  // did not record would leave no trace the Server cannot erase.
  describe('release log', () => {
    it('records a built-in release with its secret, project and version', async () => {
      const socketPath = await start(keyring);
      const source = await stored(socketPath, 'mc-live-key');
      const logPath = join(root!, 'safe-releases.json');
      expect(await readSafeReleaseLog(logPath)).toBeUndefined();

      await releaseSecretValue({ socketPath, projectId: 'outlet', source: forRelease(source) });

      const log = await readSafeReleaseLog(logPath);
      expect(log).toMatchObject({ total: 1 });
      expect(log?.entries).toEqual([
        {
          at: expect.any(String),
          secretId: 'sec_1',
          projectId: 'shop',
          usedInProjectId: 'outlet',
          name: 'MAILCHIMP_API_KEY',
          version: 1,
        },
      ]);
      expect(await readFile(logPath, 'utf8')).not.toContain('mc-live-key');
    });

    it('does not record what brokered HTTP injects or what an import stores', async () => {
      const socketPath = await start(keyring);
      const source = await stored(socketPath, 'mc-live-key');
      const result = await useSecretHttp({
        socketPath,
        projectId: 'shop',
        request: {
          method: 'GET',
          url: 'https://api.example.com/v1/lists',
          secretAlias: binding.name,
          auth: { header: 'authorization', scheme: 'Bearer' },
        },
        secrets: [source],
        authorize: async () => true,
      });
      expect(result.status).toBe(200);
      expect(await readSafeReleaseLog(join(root!, 'safe-releases.json'))).toBeUndefined();
    });

    it('releases nothing built-in without a place to record it', async () => {
      const socketPath = await start(keyring, { releaseLog: false });
      const source = await stored(socketPath, 'mc-live-key');
      await expect(
        releaseSecretValue({ socketPath, projectId: 'shop', source: forRelease(source) }),
      ).rejects.toBeInstanceOf(DopplerSecretResolutionError);
    });

    it('releases nothing built-in while its log is damaged or cannot be written', async () => {
      const socketPath = await start(keyring);
      const source = await stored(socketPath, 'mc-live-key');
      const logPath = join(root!, 'safe-releases.json');
      await writeFile(logPath, '{"format":1');
      await expect(
        releaseSecretValue({ socketPath, projectId: 'shop', source: forRelease(source) }),
      ).rejects.toBeInstanceOf(DopplerSecretResolutionError);
      // Not repaired by starting over: that would erase what the log showed.
      expect(await readFile(logPath, 'utf8')).toBe('{"format":1');

      await rm(logPath);
      await mkdir(logPath);
      await expect(
        releaseSecretValue({ socketPath, projectId: 'shop', source: forRelease(source) }),
      ).rejects.toBeInstanceOf(DopplerSecretResolutionError);
    });
  });
});

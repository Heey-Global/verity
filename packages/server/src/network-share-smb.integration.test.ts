// Runs the SMB adapter against a real Samba server. It needs a running smbd and
// is skipped unless VERITY_SMB_TEST describes one, as JSON:
//   { "binary": "/usr/bin/smbclient", "ldLibraryPath": "…", "host": "127.0.0.1",
//     "port": 4450, "share": "team", "username": "verity", "password": "…",
//     "root": "/path/the/share/serves", "unencryptedPort": 4451 }
// `unencryptedPort`, when given, is a second smbd on the same share with
// `server smb encrypt = off`; the adapter must refuse it.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createHash } from 'node:crypto';
import { lockedSmbDelete } from './network-share-locked-delete.js';
import { NetworkShareError, SmbClient, type SmbTarget } from './network-share-smb.js';

interface SmbTestServer {
  binary: string;
  ldLibraryPath?: string;
  host: string;
  port: number;
  share: string;
  username: string;
  password: string;
  root: string;
  unencryptedPort?: number;
}

const config = process.env.VERITY_SMB_TEST
  ? (JSON.parse(process.env.VERITY_SMB_TEST) as SmbTestServer)
  : undefined;

describe.skipIf(!config)('SmbClient against Samba', () => {
  // The body is still evaluated when skipped; keep it safe without a server.
  const server = config ?? ({} as SmbTestServer);
  const client = new SmbClient({
    binary: server.binary,
    env: {
      ...(server.ldLibraryPath ? { LD_LIBRARY_PATH: server.ldLibraryPath } : {}),
      // This fixture must configure the share with follow symlinks = no.
      VERITY_SMB_NO_LINK_SHARES: JSON.stringify([[server.host, server.port ?? 445, server.share]]),
    },
    timeoutMs: 20_000,
  });
  const target = (patch: Partial<SmbTarget> = {}): SmbTarget => ({
    host: server.host,
    port: server.port,
    share: server.share,
    username: server.username,
    password: Buffer.from(server.password),
    ...patch,
  });
  const base = `verity-test-${process.pid}`;
  const local = (...parts: string[]) => join(server.root, base, ...parts);
  const failure = async (work: Promise<unknown>) => {
    const error = await work.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(NetworkShareError);
    return (error as NetworkShareError).code;
  };

  beforeAll(() => {
    mkdirSync(local('Briefs'), { recursive: true });
    mkdirSync(local('Other'), { recursive: true });
    writeFileSync(local('Briefs', 'kickoff.md'), 'hello');
  });
  afterAll(() => {
    rmSync(local(), { recursive: true, force: true });
  });

  it('connects with encryption and reports sign-in and share errors', async () => {
    await client.test(target());
    expect(await failure(client.test(target({ password: Buffer.from('wrong') })))).toBe(
      'sign_in_failed',
    );
    expect(await failure(client.test(target({ share: 'no-such-share' })))).toBe('share_not_found');
    expect(await failure(client.test(target({ port: 1 })))).toBe('unreachable');
  });

  // The adapter's promise is that file content never crosses the network in
  // the clear; a server that will not encrypt must be refused, not used.
  it.skipIf(!config?.unencryptedPort)('refuses a server without SMB3 encryption', async () => {
    // A specific code, not just any failure: an unreachable test server must
    // not let this pass.
    expect(await failure(client.test(target({ port: server.unencryptedPort! })))).toBe(
      'encryption_unavailable',
    );
    await expect(client.list(target({ port: server.unencryptedPort! }), base)).rejects.toThrow(
      NetworkShareError,
    );
  });

  it('reads a file using the private-use characters returned by list', async () => {
    const name = 'Track\uF022 question\uF025.mp3';
    const folder = `${base}/Other`;
    writeFileSync(local('Other', name), 'audio');
    try {
      const entries = await client.list(target(), folder);
      expect(entries).toEqual([{ name, kind: 'file', size: 5 }]);
      const file = await client.read(target(), `${folder}/${entries[0]!.name}`);
      expect(file.content.toString()).toBe('audio');
    } finally {
      rmSync(local('Other', name), { force: true });
    }
  });

  it('lists folders and reads files', async () => {
    expect(await client.list(target(), base)).toEqual([
      { name: 'Briefs', kind: 'folder', size: 0 },
      { name: 'Other', kind: 'folder', size: 0 },
    ]);
    const read = await client.read(target(), `${base}/Briefs/kickoff.md`);
    expect(read.content.toString()).toBe('hello');
    expect(await failure(client.read(target(), `${base}/Briefs/missing.md`))).toBe('not_found');
    expect(await failure(client.read(target(), `${base}/Briefs`))).toBe('not_a_file');
  });

  it.skipIf(config?.port !== 445)(
    'moves a populated folder and deletes its verified tree',
    async () => {
      mkdirSync(local('To remove', 'Nested'), { recursive: true });
      writeFileSync(local('To remove', 'Nested', 'large.bin'), Buffer.alloc(11_000_000));
      await client.rename(target(), 'folder', `${base}/To remove`, `${base}/Renamed`);
      await client.rename(target(), 'folder', `${base}/Renamed`, `${base}/Other/Moved`);
      const path = `${base}/Other/Moved`;
      const large = `${path}/Nested/large.bin`;
      const version = await client.stat(target(), large);
      expect(version.size).toBe(11_000_000);
      const approved = await client.inspectDeleteFile(target(), large, version.version);
      await client.deleteVerifiedFile(target(), large, approved, async () => {});
      writeFileSync(local('Other', 'Moved', 'Nested', '.hidden'), 'hidden');
      const tree = await client.inspectDeleteTree(target(), path);
      expect(tree).toMatchObject({ files: 1, folders: 1, bytes: 6 });
      await client.deleteTree(target(), path, tree.digest);
      expect(await failure(client.info(target(), path))).toBe('not_found');
    },
  );

  it.skipIf(config?.port !== 445)(
    'keeps the approved file locked until deletion is committed',
    async () => {
      const name = `${base}/Other/locked.txt`;
      const content = Buffer.from('approved contents');
      writeFileSync(local('Other', 'locked.txt'), content);
      await lockedSmbDelete(
        target(),
        name,
        content.byteLength,
        createHash('sha256').update(content).digest('hex'),
        async () => {
          await expect(
            client.rename(target(), 'file', name, `${base}/Other/replacement.txt`),
          ).rejects.toBeInstanceOf(NetworkShareError);
        },
      );
      expect(await failure(client.info(target(), name))).toBe('not_found');
    },
  );

  it('creates files without ever replacing one', async () => {
    await client.create(target(), `${base}/Briefs/new notes.md`, Buffer.from('fresh'));
    expect(readFileSync(local('Briefs', 'new notes.md'), 'utf8')).toBe('fresh');
    expect(
      await failure(client.create(target(), `${base}/Briefs/kickoff.md`, Buffer.from('x'))),
    ).toBe('already_exists');
    expect(readFileSync(local('Briefs', 'kickoff.md'), 'utf8')).toBe('hello');
  });

  // A same-size change within the same second as the read must still count as
  // a conflict, leave the file untouched and leave no
  // temporary upload behind.
  it('updates only the version it read', async () => {
    const { version } = await client.read(target(), `${base}/Briefs/kickoff.md`);
    writeFileSync(local('Briefs', 'kickoff.md'), 'HELLO');
    expect(
      await failure(
        client.update(target(), `${base}/Briefs/kickoff.md`, Buffer.from('mine'), version),
      ),
    ).toBe('conflict');
    expect(readFileSync(local('Briefs', 'kickoff.md'), 'utf8')).toBe('HELLO');
    const current = await client.read(target(), `${base}/Briefs/kickoff.md`);
    await client.update(
      target(),
      `${base}/Briefs/kickoff.md`,
      Buffer.from('mine'),
      current.version,
    );
    expect(readFileSync(local('Briefs', 'kickoff.md'), 'utf8')).toBe('mine');
    expect((await client.list(target(), `${base}/Briefs`)).map((entry) => entry.name)).toEqual([
      'kickoff.md',
      'new notes.md',
    ]);
  });

  // The agent's folder changes rest on these smbclient commands refusing to
  // replace a name, refusing a non-empty folder and keeping a changed file.
  it('creates, renames, moves and deletes without replacing anything', async () => {
    await client.createFolder(target(), `${base}/Other/Reviews`);
    expect(await failure(client.createFolder(target(), `${base}/Other/Reviews`))).toBe(
      'already_exists',
    );
    writeFileSync(local('Other', 'Reviews', 'q1.md'), 'q1');
    writeFileSync(local('Other', 'taken.md'), 'taken');
    await client.rename(
      target(),
      'file',
      `${base}/Other/Reviews/q1.md`,
      `${base}/Other/Reviews/Q1 notes.md`,
    );
    expect(
      await failure(
        client.rename(
          target(),
          'file',
          `${base}/Other/Reviews/Q1 notes.md`,
          `${base}/Other/taken.md`,
        ),
      ),
    ).toBe('already_exists');
    expect(readFileSync(local('Other', 'taken.md'), 'utf8')).toBe('taken');
    expect(
      await failure(client.rename(target(), 'folder', `${base}/Other/taken.md`, `${base}/x.md`)),
    ).toBe('not_a_folder');
    await client.createFolder(target(), `${base}/Archive`);
    await client.rename(target(), 'folder', `${base}/Other/Reviews`, `${base}/Archive/Reviews`);
    expect(readFileSync(local('Archive', 'Reviews', 'Q1 notes.md'), 'utf8')).toBe('q1');

    expect(await failure(client.deleteFolder(target(), `${base}/Archive/Reviews`))).toBe(
      'not_empty',
    );
    const { version } = await client.read(target(), `${base}/Archive/Reviews/Q1 notes.md`);
    writeFileSync(local('Archive', 'Reviews', 'Q1 notes.md'), 'Q1');
    expect(
      await failure(client.deleteFile(target(), `${base}/Archive/Reviews/Q1 notes.md`, version)),
    ).toBe('conflict');
    expect(readFileSync(local('Archive', 'Reviews', 'Q1 notes.md'), 'utf8')).toBe('Q1');
    const current = await client.read(target(), `${base}/Archive/Reviews/Q1 notes.md`);
    await client.deleteFile(target(), `${base}/Archive/Reviews/Q1 notes.md`, current.version);
    await client.deleteFolder(target(), `${base}/Archive/Reviews`);
    expect(await client.list(target(), `${base}/Archive`)).toEqual([]);
  });
});

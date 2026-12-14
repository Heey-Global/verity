import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Decrypter, generateIdentity, identityToRecipient } from 'age-encryption';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  SafeKeyEscrowRefusedError,
  escrowSafeMasterKey,
  recipientFingerprint,
  restoreSafeMasterKey,
  safeKeyEscrowPinPath,
} from './safe-key-escrow.js';
import {
  SafeApprovalStateDamagedError,
  readSafeApprovalState,
  safeApprovalStatePath,
} from './safe-approval-devices.js';
import { SafeKeyringError, createSafeKeyring, loadSafeKeyring } from './safe-keyring.js';
import {
  SecretSafeOutdatedError,
  assertSecretSafeOperation,
  escrowSafeKey,
  secretHttpSocketPath,
  startSecretHttpServer,
  type SecretHttpServer,
} from './secret-http-service.js';

const master = new Uint8Array(32).fill(7);
const keyring = createSafeKeyring(master);

async function pair(): Promise<{ identity: string; recipient: string }> {
  const identity = await generateIdentity();
  return { identity, recipient: await identityToRecipient(identity) };
}

async function open(identity: string, envelope: Uint8Array): Promise<Uint8Array> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  return decrypter.decrypt(envelope);
}

let root: string;
let pinPath: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vke-'));
  pinPath = safeKeyEscrowPinPath(join(root, 'safe-master.key'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('Safe master key escrow', () => {
  it('pins the first recipient and encrypts the master key only for it', async () => {
    const first = await pair();
    const escrow = await escrowSafeMasterKey({
      pinPath,
      keyring,
      recipient: first.recipient,
      keyGeneration: 1,
    });
    expect(escrow).toMatchObject({
      reason: 'initial',
      masterKeyId: keyring.masterKeyId,
      keyGeneration: 1,
      recipientFingerprint: recipientFingerprint(first.recipient),
    });
    expect(Buffer.from(await open(first.identity, escrow.envelope))).toEqual(Buffer.from(master));
    // Restore checks the recovered key against the recorded ID, not the Server's word.
    expect(createSafeKeyring(await open(first.identity, escrow.envelope)).masterKeyId).toBe(
      escrow.masterKeyId,
    );
    const other = await pair();
    await expect(open(other.identity, escrow.envelope)).rejects.toThrow();
    const pin = JSON.parse(await readFile(pinPath, 'utf8')) as { history: unknown[] };
    expect(pin.history).toEqual([expect.objectContaining({ reason: 'initial', keyGeneration: 1 })]);
  });

  it('escrows again for the pinned recipient without adding to the log', async () => {
    const first = await pair();
    await escrowSafeMasterKey({ pinPath, keyring, recipient: first.recipient, keyGeneration: 1 });
    const again = await escrowSafeMasterKey({
      pinPath,
      keyring,
      recipient: first.recipient,
      keyGeneration: 1,
    });
    expect(again.reason).toBe('unchanged');
    const pin = JSON.parse(await readFile(pinPath, 'utf8')) as { history: unknown[] };
    expect(pin.history).toHaveLength(1);
  });

  // The rule a compromised Server runs into: redirecting the escrow needs a claimed
  // replacement, and going back to an earlier, possibly exposed key is impossible.
  it('accepts another recipient only with a higher key generation', async () => {
    const first = await pair();
    const second = await pair();
    const attacker = await pair();
    await escrowSafeMasterKey({ pinPath, keyring, recipient: first.recipient, keyGeneration: 2 });
    for (const keyGeneration of [1, 2]) {
      await expect(
        escrowSafeMasterKey({ pinPath, keyring, recipient: attacker.recipient, keyGeneration }),
      ).rejects.toBeInstanceOf(SafeKeyEscrowRefusedError);
    }
    const replaced = await escrowSafeMasterKey({
      pinPath,
      keyring,
      recipient: second.recipient,
      keyGeneration: 3,
    });
    expect(replaced.reason).toBe('replacement');
    await expect(
      escrowSafeMasterKey({ pinPath, keyring, recipient: first.recipient, keyGeneration: 3 }),
    ).rejects.toBeInstanceOf(SafeKeyEscrowRefusedError);
    const pin = JSON.parse(await readFile(pinPath, 'utf8')) as {
      recipient: string;
      history: { reason: string; keyGeneration: number }[];
    };
    expect(pin.recipient).toBe(second.recipient);
    expect(pin.history.map(({ reason, keyGeneration }) => [reason, keyGeneration])).toEqual([
      ['initial', 2],
      ['replacement', 3],
    ]);
  });

  // The first entry names the recipient trusted on first use; a Server claiming many
  // replacements must not be able to push it out of the Safe's own log.
  it('keeps the first entry when the log reaches its bound', async () => {
    const first = await pair();
    await escrowSafeMasterKey({ pinPath, keyring, recipient: first.recipient, keyGeneration: 1 });
    for (let keyGeneration = 2; keyGeneration <= 40; keyGeneration++) {
      const next = await pair();
      await escrowSafeMasterKey({ pinPath, keyring, recipient: next.recipient, keyGeneration });
    }
    const pin = JSON.parse(await readFile(pinPath, 'utf8')) as {
      history: { reason: string; keyGeneration: number }[];
    };
    expect(pin.history).toHaveLength(32);
    expect(pin.history[0]).toMatchObject({ reason: 'initial', keyGeneration: 1 });
    expect(pin.history.at(-1)).toMatchObject({ reason: 'replacement', keyGeneration: 40 });
  });

  // Higher generation or not, a replaced recovery key may have been exposed.
  it('refuses a recipient that is still in its log', async () => {
    const first = await pair();
    const second = await pair();
    await escrowSafeMasterKey({ pinPath, keyring, recipient: first.recipient, keyGeneration: 1 });
    await escrowSafeMasterKey({ pinPath, keyring, recipient: second.recipient, keyGeneration: 2 });
    await expect(
      escrowSafeMasterKey({ pinPath, keyring, recipient: first.recipient, keyGeneration: 3 }),
    ).rejects.toBeInstanceOf(SafeKeyEscrowRefusedError);
  });

  it('pins only one of two concurrent first requests', async () => {
    const [a, b] = await Promise.all([pair(), pair()]);
    const results = await Promise.allSettled([
      escrowSafeMasterKey({ pinPath, keyring, recipient: a.recipient, keyGeneration: 1 }),
      escrowSafeMasterKey({ pinPath, keyring, recipient: b.recipient, keyGeneration: 1 }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  // Reading a damaged pin as "no pin" would trust whichever recipient comes next.
  it('refuses to escrow over a damaged pin', async () => {
    const first = await pair();
    await writeFile(pinPath, '{"format":1,');
    await expect(
      escrowSafeMasterKey({ pinPath, keyring, recipient: first.recipient, keyGeneration: 1 }),
    ).rejects.toBeInstanceOf(SafeKeyEscrowRefusedError);
  });

  it('refuses recipients that are not native age X25519 keys', async () => {
    for (const recipient of ['age1', 'ssh-ed25519 AAAA', `AGE-SECRET-KEY-1${'Q'.repeat(58)}`]) {
      await expect(
        escrowSafeMasterKey({ pinPath, keyring, recipient, keyGeneration: 1 }),
      ).rejects.toBeInstanceOf(SafeKeyringError);
    }
  });
});

describe('escrow over the Safe socket', () => {
  let server: SecretHttpServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function start(withPin: boolean): Promise<string> {
    const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
    server = await startSecretHttpServer({
      socketPath,
      keyring,
      escrowPinPath: withPin ? pinPath : undefined,
      resolveSecret: () => Promise.reject(new Error('unused')),
    });
    return socketPath;
  }

  it('returns an escrow the recovery key opens and reports a refused recipient', async () => {
    const socketPath = await start(true);
    await assertSecretSafeOperation(socketPath, 'escrow');
    const first = await pair();
    const escrow = await escrowSafeKey({
      socketPath,
      recipient: first.recipient,
      keyGeneration: 1,
    });
    expect(escrow).toMatchObject({ reason: 'initial', masterKeyId: keyring.masterKeyId });
    expect(Buffer.from(await open(first.identity, Buffer.from(escrow.envelope, 'base64')))).toEqual(
      Buffer.from(master),
    );
    const other = await pair();
    await expect(
      escrowSafeKey({ socketPath, recipient: other.recipient, keyGeneration: 1 }),
    ).rejects.toBeInstanceOf(SafeKeyEscrowRefusedError);
  });

  it('does not offer escrow without a place to pin the recipient', async () => {
    const socketPath = await start(false);
    await expect(assertSecretSafeOperation(socketPath, 'escrow')).rejects.toBeInstanceOf(
      SecretSafeOutdatedError,
    );
  });
});

describe('restoring a master key from an escrow', () => {
  const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

  // The Safe that starts on the restored host must open the old values, and its first
  // escrow must treat the recovery key that was used as its own, not as a replacement.
  it('hands the Safe the key and pins the recovery key that opened it', async () => {
    const first = await pair();
    const { masterKeyId } = await restoreSafeMasterKey({
      directory: root,
      key: master,
      recipient: first.recipient,
      keyGeneration: 1,
      owner,
    });
    expect(masterKeyId).toBe(keyring.masterKeyId);
    const loaded = await loadSafeKeyring(join(root, 'safe-master.key'));
    expect(loaded).toMatchObject({ created: false });
    expect(loaded.keyring.masterKeyId).toBe(keyring.masterKeyId);
    // Escrow restores the key, not the protection state. Even though the key is usable,
    // a fresh volume may not assume that the restored ciphertexts were unprotected.
    await expect(
      readSafeApprovalState(safeApprovalStatePath(join(root, 'safe-master.key'))),
    ).rejects.toBeInstanceOf(SafeApprovalStateDamagedError);
    const escrow = await escrowSafeMasterKey({
      pinPath,
      keyring: loaded.keyring,
      recipient: first.recipient,
      keyGeneration: 1,
    });
    expect(escrow.reason).toBe('unchanged');
    // A prior installer can leave the same master key on disk without a marker.
    await rm(join(root, 'safe-approvals.json.restore-pending'));
    // Repeating the restore with the same key reinstates the protection requirement.
    await expect(
      restoreSafeMasterKey({
        directory: root,
        key: master,
        recipient: first.recipient,
        keyGeneration: 1,
        owner,
      }),
    ).resolves.toEqual({ masterKeyId, protectionPending: true });
  });

  it('leaves the volume untouched when another recovery key is pinned', async () => {
    const first = await pair();
    await escrowSafeMasterKey({ pinPath, keyring, recipient: first.recipient, keyGeneration: 1 });
    await expect(
      restoreSafeMasterKey({
        directory: root,
        key: master,
        recipient: (await pair()).recipient,
        keyGeneration: 1,
        owner,
      }),
    ).rejects.toBeInstanceOf(SafeKeyEscrowRefusedError);
    await expect(readFile(join(root, 'safe-master.key'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  // Values sealed under a key already in place would be lost with it.
  it('never replaces another key or another pinned recovery key', async () => {
    const first = await pair();
    await restoreSafeMasterKey({
      directory: root,
      key: master,
      recipient: first.recipient,
      keyGeneration: 1,
      owner,
    });
    await expect(
      restoreSafeMasterKey({
        directory: root,
        key: new Uint8Array(32).fill(9),
        recipient: first.recipient,
        keyGeneration: 1,
        owner,
      }),
    ).rejects.toBeInstanceOf(SafeKeyEscrowRefusedError);
    expect(await readFile(join(root, 'safe-master.key'))).toEqual(Buffer.from(master));
    await expect(
      restoreSafeMasterKey({
        directory: root,
        key: master,
        recipient: (await pair()).recipient,
        keyGeneration: 2,
        owner,
      }),
    ).rejects.toBeInstanceOf(SafeKeyEscrowRefusedError);
  });
});

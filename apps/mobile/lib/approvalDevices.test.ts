import { generateKeyPairSync, randomBytes, verify, type KeyObject } from 'node:crypto';

import {
  approvalDeviceEnrollmentSchema,
  deviceApprovalSigningText,
  type DevicePairing,
  type DeviceSignedApproval,
  type RegisteredApprovalDevice,
  type VerityClient,
} from '@verity/mobile';

import {
  answerPairing,
  approvalDeviceLabel,
  confirmingDigits,
  confirmPairing,
  enrollFirstApprovalDevice,
  finishAddingThisDevice,
  loadApprovalDevices,
  removeApprovalDevice,
  revealThisDevice,
  secretSigningReadiness,
  signSecretUse,
  startAddingThisDevice,
} from './approvalDevices';

/** Each simulated device keeps its own secure storage and secure-hardware keys. */
const mockStores = { iphone: new Map<string, string>(), ipad: new Map<string, string>() };
const mockKeys = new Map<string, KeyObject>();
let mockDevice: keyof typeof mockStores = 'iphone';
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockStores[mockDevice].get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    mockStores[mockDevice].set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    mockStores[mockDevice].delete(key);
  },
}));
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: async (_algorithm: string, text: string) =>
    jest.requireActual('node:crypto').createHash('sha256').update(text).digest('hex'),
  getRandomBytes: (length: number) =>
    new Uint8Array(jest.requireActual('node:crypto').randomBytes(length)),
}));
jest.mock('./serverProfile', () => ({ getServerProfile: () => ({ serverId: 'server-1' }) }));
jest.mock('./safeSecrets', () => ({ pinnedSafeIdentity: async () => 'a'.repeat(64) }));
const mockDeleted: string[] = [];
jest.mock('./approvalSigner', () => {
  const crypto = jest.requireActual('node:crypto');
  return {
    approvalSignerAvailability: async () => ({ available: true }),
    createApprovalSigningKey: async () => {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const jwk = publicKey.export({ format: 'jwk' });
      const raw = Buffer.concat([
        Buffer.from([4]),
        Buffer.from(jwk.x, 'base64url'),
        Buffer.from(jwk.y, 'base64url'),
      ]);
      const handle = crypto.randomUUID();
      mockKeys.set(handle, privateKey);
      return {
        handle,
        keyId: crypto.createHash('sha256').update(raw).digest('hex'),
        publicKey: raw.toString('base64url'),
      };
    },
    signApprovalText: async (handle: string, text: string) =>
      crypto
        .sign('sha256', Buffer.from(text), { key: mockKeys.get(handle), dsaEncoding: 'ieee-p1363' })
        .toString('base64url'),
    deleteApprovalSigningKey: async (handle: string) => {
      mockDeleted.push(handle);
    },
  };
});

function publicKeyObject(raw: string) {
  const bytes = Buffer.from(raw, 'base64url');
  return {
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: bytes.subarray(1, 33).toString('base64url'),
      y: bytes.subarray(33).toString('base64url'),
    },
    format: 'jwk' as const,
  };
}

function signedBy(publicKey: string, approval: DeviceSignedApproval) {
  return verify(
    'sha256',
    Buffer.from(deviceApprovalSigningText(approval.statement)),
    { ...publicKeyObject(publicKey), dsaEncoding: 'ieee-p1363' },
    Buffer.from(approval.signature, 'base64url'),
  );
}

/**
 * The Server and Safe as the devices see them: a registry that checks real signatures
 * like the Safe, and a relay that passes the steps on unchanged unless a test tampers.
 */
function fakeServer(personId = 'holger') {
  const devices: RegisteredApprovalDevice[] = [];
  const pairings = new Map<string, DevicePairing>();
  const tamper: { response?: (pairing: DevicePairing) => DevicePairing } = {};
  const update = (id: string, next: (current: DevicePairing) => DevicePairing) => {
    const current = pairings.get(id);
    if (current === undefined) throw new Error('gone');
    const updated = next(current);
    pairings.set(id, updated);
    return updated;
  };
  const approvalDevices = {
    list: async () => ({ devices: [...devices], personId }),
    enroll: async (input: unknown) => {
      const { enrollment, approval } = approvalDeviceEnrollmentSchema.parse(input);
      if (enrollment.statement.kind !== 'device-enroll') throw new Error('kind');
      const { device } = enrollment.statement;
      if (!signedBy(device.publicKey, enrollment)) throw new Error('enrollment signature');
      if (devices.length > 0) {
        const signer = devices.find((entry) => entry.keyId === approval?.statement.deviceKeyId);
        if (approval === undefined || signer === undefined || !signedBy(signer.publicKey, approval))
          throw new Error('needs a device-add from a registered device');
      }
      const entry: RegisteredApprovalDevice = {
        ...device,
        addedAt: '2026-12-11T10:00:00Z',
        addedBy:
          approval === undefined
            ? { kind: 'first-use' }
            : { kind: 'device', keyId: approval.statement.deviceKeyId },
      };
      devices.push(entry);
      return entry;
    },
    remove: async (approval: DeviceSignedApproval) => {
      if (approval.statement.kind !== 'device-remove') throw new Error('kind');
      const signer = devices.find((entry) => entry.keyId === approval.statement.deviceKeyId);
      if (signer === undefined || !signedBy(signer.publicKey, approval)) throw new Error('sig');
      const { removedKeyId } = approval.statement;
      devices.splice(
        devices.findIndex((entry) => entry.keyId === removedKeyId),
        1,
      );
    },
    pairings: {
      start: async (input: { label: string; commitment: string }) => {
        const pairing: DevicePairing = {
          id: randomBytes(16).toString('base64url'),
          personId,
          ...input,
          expiresAt: '2026-12-11T10:05:00Z',
          state: 'waiting',
        };
        pairings.set(pairing.id, pairing);
        return pairing;
      },
      list: async () => [...pairings.values()],
      get: async (id: string) => pairings.get(id)!,
      respond: async (id: string, response: { keyId: string; nonce: string }) =>
        update(id, (current) => {
          const answered = { ...current, state: 'answered', response } as DevicePairing;
          return tamper.response?.(answered) ?? answered;
        }),
      reveal: async (id: string, reveal: { publicKey: string; nonce: string }) =>
        update(id, (current) => ({ ...current, state: 'revealed', reveal }) as DevicePairing),
      approve: async (id: string, approval: DeviceSignedApproval) =>
        update(id, (current) => ({ ...current, state: 'approved', approval }) as DevicePairing),
      cancel: async (id: string) => {
        pairings.delete(id);
      },
    },
  };
  const client = { safeSecrets: { approvalDevices }, liveBaseUrl: () => 'http://x' };
  return { client: client as unknown as VerityClient, devices, tamper };
}

beforeEach(() => {
  mockStores.iphone.clear();
  mockStores.ipad.clear();
  mockKeys.clear();
  mockDeleted.length = 0;
  mockDevice = 'iphone';
});

it('makes device labels the contracts accept', () => {
  expect(approvalDeviceLabel('Holger’s iPad')).toBe("Holger's iPad");
  expect(approvalDeviceLabel('Zoë’s Pixel 9')).toBe("Zoe's Pixel 9");
  expect(approvalDeviceLabel('✨')).toBe('Verity device');
});

it('sets up the first device, then adds a second by comparing digits', async () => {
  const server = fakeServer();
  const iphone = await enrollFirstApprovalDevice(server.client, 'shop', "Holger's iPhone");
  expect(iphone.addedBy).toEqual({ kind: 'first-use' });
  expect((await loadApprovalDevices(server.client, 'shop')).thisDevice?.keyId).toBe(iphone.keyId);

  mockDevice = 'ipad';
  expect((await loadApprovalDevices(server.client, 'shop')).thisDevice).toBeUndefined();
  await expect(enrollFirstApprovalDevice(server.client, 'shop')).rejects.toThrow(
    'Another device already approves secrets',
  );
  const started = await startAddingThisDevice(server.client, 'shop', "Holger's iPad");

  mockDevice = 'iphone';
  const answer = await answerPairing(server.client, 'shop', started.pairing.id);

  mockDevice = 'ipad';
  const answered = await server.client.safeSecrets.approvalDevices.pairings.get(started.pairing.id);
  const { pairing: revealed, digits: onIpad } = await revealThisDevice(
    server.client,
    started,
    answered,
  );

  mockDevice = 'iphone';
  expect(confirmingDigits(answer, revealed)).toBe(onIpad);
  const approved = await confirmPairing(server.client, 'shop', answer, revealed);

  mockDevice = 'ipad';
  const ipad = await finishAddingThisDevice(server.client, 'shop', started, approved);
  expect(ipad.addedBy).toEqual({ kind: 'device', keyId: iphone.keyId });
  expect(ipad.label).toBe("Holger's iPad");
  expect((await loadApprovalDevices(server.client, 'shop')).thisDevice?.keyId).toBe(ipad.keyId);
});

it('keeps the key of a registration whose reply was lost', async () => {
  const server = fakeServer();
  const original = server.client.safeSecrets.approvalDevices.enroll;
  server.client.safeSecrets.approvalDevices.enroll = async (input) => {
    await original(input);
    throw new Error('connection lost');
  };
  await expect(enrollFirstApprovalDevice(server.client, 'shop')).rejects.toThrow('connection lost');
  server.client.safeSecrets.approvalDevices.enroll = original;
  // The retry finds the registered key instead of making a new one the Safe would refuse.
  const retried = await enrollFirstApprovalDevice(server.client, 'shop');
  expect(server.devices).toHaveLength(1);
  expect(retried.keyId).toBe(server.devices[0]!.keyId);
});

it('never shows digits when the relay swapped the confirming random value', async () => {
  const server = fakeServer();
  await enrollFirstApprovalDevice(server.client, 'shop');
  mockDevice = 'ipad';
  const started = await startAddingThisDevice(server.client, 'shop');
  mockDevice = 'iphone';
  server.tamper.response = (pairing) =>
    ({
      ...pairing,
      response: {
        ...(pairing as Extract<DevicePairing, { state: 'answered' }>).response,
        nonce: randomBytes(32).toString('base64url'),
      },
    }) as DevicePairing;
  const answer = await answerPairing(server.client, 'shop', started.pairing.id);
  mockDevice = 'ipad';
  const answered = await server.client.safeSecrets.approvalDevices.pairings.get(started.pairing.id);
  const { pairing: revealed } = await revealThisDevice(server.client, started, answered);
  mockDevice = 'iphone';
  expect(() => confirmingDigits(answer, revealed)).toThrow('changed on its way');
  await expect(confirmPairing(server.client, 'shop', answer, revealed)).rejects.toThrow(
    'changed on its way',
  );
});

// A double tap must not replace the key the first tap is registering: the Safe would
// hold a key whose private half is gone, and the first device could never sign again.
it('registers one usable key when set-up is started twice at once', async () => {
  const server = fakeServer();
  const [a, b] = await Promise.all([
    enrollFirstApprovalDevice(server.client, 'shop'),
    enrollFirstApprovalDevice(server.client, 'shop'),
  ]);
  expect(server.devices).toHaveLength(1);
  expect(a.keyId).toBe(b.keyId);
  expect(mockDeleted).toEqual([]);
  expect((await loadApprovalDevices(server.client, 'shop')).thisDevice?.keyId).toBe(a.keyId);
});

it('keeps its key when the Safe refuses a removal', async () => {
  const server = fakeServer();
  const iphone = await enrollFirstApprovalDevice(server.client, 'shop');
  server.devices.push({ ...iphone, keyId: 'b'.repeat(64), label: 'Holger iPad' });
  server.client.safeSecrets.approvalDevices.remove = async () => {
    throw new Error('refused');
  };
  await expect(removeApprovalDevice(server.client, 'shop', iphone.keyId)).rejects.toThrow(
    'refused',
  );
  expect(mockDeleted).toEqual([]);
  expect((await loadApprovalDevices(server.client, 'shop')).thisDevice?.keyId).toBe(iphone.keyId);
});

// The registry comes through the Server. A wrong answer that leaves this device's key out
// must not destroy it: the device adds a key, and uses the old one once it is listed again.
it('keeps a key the registry left out, and uses it when listed again', async () => {
  const server = fakeServer();
  const first = await enrollFirstApprovalDevice(server.client, 'shop');
  const listed = [...server.devices];
  server.devices.length = 0;
  const again = await enrollFirstApprovalDevice(server.client, 'shop', 'Renamed iPhone');
  expect(again.keyId).not.toBe(first.keyId);
  expect(again.label).toBe('Renamed iPhone');
  expect(mockDeleted).toEqual([]);
  server.devices.splice(0, server.devices.length, ...listed);
  expect((await loadApprovalDevices(server.client, 'shop')).thisDevice?.keyId).toBe(first.keyId);
});

it('never removes the last device, and forgets its own key once removed', async () => {
  const server = fakeServer();
  const iphone = await enrollFirstApprovalDevice(server.client, 'shop');
  await expect(removeApprovalDevice(server.client, 'shop', iphone.keyId)).rejects.toThrow(
    'cannot be removed',
  );
  // A second device, added directly to the registry for brevity.
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({
    format: 'jwk',
  });
  server.devices.push({
    keyId: 'b'.repeat(64),
    publicKey: Buffer.concat([
      Buffer.from([4]),
      Buffer.from(other.x!, 'base64url'),
      Buffer.from(other.y!, 'base64url'),
    ]).toString('base64url'),
    label: 'Holger iPad',
    personId: 'holger',
    addedAt: '2026-12-11T10:00:00Z',
    addedBy: { kind: 'device', keyId: iphone.keyId },
  });
  await removeApprovalDevice(server.client, 'shop', iphone.keyId);
  expect(server.devices.map((device) => device.keyId)).toEqual(['b'.repeat(64)]);
  expect(mockDeleted).toHaveLength(1);
  expect([...mockStores.iphone.values()]).toEqual(['[]']);
});

// ADR 0038: a use of a protected secret is signed by this device's registered key, for the
// Safe it pinned; a device that is not registered yet must not sign with a stray key.
it('signs a secret use with the registered key, and tells what a device still needs', async () => {
  const server = fakeServer();
  expect(await secretSigningReadiness(server.client, 'shop')).toEqual({ state: 'first-device' });
  const iphone = await enrollFirstApprovalDevice(server.client, 'shop', "Holger's iPhone");
  expect(await secretSigningReadiness(server.client, 'shop')).toEqual({ state: 'ready' });
  const card = {
    projectId: 'shop',
    secrets: [
      {
        alias: 'STRIPE_SECRET_KEY',
        secretId: 'sec-1',
        version: 1,
        ownerProjectId: 'shop',
        valueSha256: 'b'.repeat(64),
        protection: 'device' as const,
      },
    ],
  };
  const use = {
    kind: 'http' as const,
    request: {
      url: 'https://api.stripe.com/v1/customers',
      secretAlias: 'STRIPE_SECRET_KEY',
      auth: { header: 'Authorization', scheme: 'Bearer' },
    },
  };
  const approval = await signSecretUse(server.client, 'shop', card, use);
  expect(approval.statement).toMatchObject({
    kind: 'http',
    safe: 'a'.repeat(64),
    deviceKeyId: iphone.keyId,
    projectId: 'shop',
  });
  expect(signedBy(iphone.publicKey, approval)).toBe(true);

  mockDevice = 'ipad';
  expect(await secretSigningReadiness(server.client, 'shop')).toEqual({ state: 'add-device' });
  await expect(signSecretUse(server.client, 'shop', card, use)).rejects.toThrow(
    'does not approve secrets yet',
  );
});

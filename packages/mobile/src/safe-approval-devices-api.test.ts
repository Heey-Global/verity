import { randomBytes } from 'node:crypto';

import {
  deviceApprovalStatementSchema,
  devicePairingCommitmentPreimage,
  type DevicePairing,
} from '@verity/secret-contracts';
import { describe, expect, it } from 'vitest';

import {
  approvalDeviceKeyId,
  answerDevicePairing,
  confirmingPairingDigits,
  DevicePairingMismatchError,
  deviceRegistryStatement,
  newDevicePairingDigits,
  newPairingNonce,
  safeApprovalDevicesClient,
  startDevicePairing,
} from './safe-approval-devices-api.js';

const random = (bytes: number) => new Uint8Array(randomBytes(bytes));
const publicKey = () => Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString('base64url');

/** One request as an honest relay hands it on, after both sides took their step. */
function relayed() {
  const ipad = { label: 'Holger iPad', personId: 'holger', publicKey: publicKey() };
  const started = startDevicePairing(ipad.publicKey, random);
  const waiting: DevicePairing = {
    id: 'AAECAwQFBgcICQoLDA0ODw',
    personId: ipad.personId,
    label: ipad.label,
    commitment: started.commitment,
    expiresAt: '2026-12-11T10:05:00Z',
    state: 'waiting',
  };
  const answer = answerDevicePairing(waiting, 'c'.repeat(64), random);
  const confirmer = answer.response;
  const pairing: DevicePairing = {
    ...waiting,
    state: 'revealed',
    response: confirmer,
    reveal: started.reveal,
  };
  return { ipad, started, answer, confirmer, pairing };
}

describe('adding a device by comparing digits', () => {
  it('shows the same digits on both devices through an honest relay', () => {
    const { ipad, started, answer, pairing } = relayed();
    const onIpad = newDevicePairingDigits(pairing, { ...ipad, reveal: started.reveal });
    const onIphone = confirmingPairingDigits(pairing, answer);
    expect(onIpad).toMatch(/^\d{6}$/u);
    expect(onIphone).toBe(onIpad);
  });

  it('commits to the key and a fresh random value each time', () => {
    const key = publicKey();
    const first = startDevicePairing(key, random);
    const second = startDevicePairing(key, random);
    expect(first.commitment).not.toBe(second.commitment);
    expect(first.reveal.nonce).not.toBe(second.reveal.nonce);
  });

  // Each case is a relay changing one thing between the devices. The device that notices
  // must refuse: showing digits computed from the relayed value would let them match.
  it('refuses a relay that swapped a value on its way', () => {
    const { ipad, started, answer, confirmer, pairing } = relayed();
    const own = { ...ipad, reveal: started.reveal };
    expect(() =>
      confirmingPairingDigits(
        { ...pairing, response: { ...confirmer, nonce: newPairingNonce(random) } },
        answer,
      ),
    ).toThrow(DevicePairingMismatchError);
    expect(() =>
      confirmingPairingDigits(
        { ...pairing, reveal: { ...started.reveal, publicKey: publicKey() } },
        answer,
      ),
    ).toThrow(DevicePairingMismatchError);
    expect(() => newDevicePairingDigits({ ...pairing, label: 'Other' }, own)).toThrow(
      DevicePairingMismatchError,
    );
    expect(() => newDevicePairingDigits({ ...pairing, commitment: 'd'.repeat(64) }, own)).toThrow(
      DevicePairingMismatchError,
    );
    // A different random value from the confirmer reaches only the new device's digits.
    const swapped = newDevicePairingDigits(
      { ...pairing, response: { ...confirmer, nonce: newPairingNonce(random) } },
      own,
    );
    expect(swapped).not.toBe(confirmingPairingDigits(pairing, answer));
    // A relay that saw the random value and then committed to a key of its own: the
    // confirming device holds the commitment it answered, so the swap is refused.
    const forged = startDevicePairing(publicKey(), random);
    expect(() =>
      confirmingPairingDigits(
        { ...pairing, commitment: forged.commitment, reveal: forged.reveal },
        answer,
      ),
    ).toThrow(DevicePairingMismatchError);
  });

  it('keeps the commitment the contract defines', () => {
    const { started } = relayed();
    const text = devicePairingCommitmentPreimage(started.reveal);
    expect(text.startsWith('verity-device-pairing-v1\ncommit\n')).toBe(true);
  });
});

describe('registry statements', () => {
  it('builds statements the Safe accepts, within their validity', () => {
    const key = publicKey();
    const device = {
      keyId: approvalDeviceKeyId(key),
      publicKey: key,
      label: 'Holger iPad',
      personId: 'holger',
    };
    const now = Date.parse('2026-12-11T10:00:00.750Z');
    const context = { safe: 'a'.repeat(64), now, random };
    const enroll = deviceRegistryStatement(
      { kind: 'device-enroll', device },
      { ...context, signerKeyId: device.keyId },
    );
    expect(deviceApprovalStatementSchema.parse(enroll)).toMatchObject({
      issuedAt: '2026-12-11T10:00:00Z',
      expiresAt: '2026-12-11T10:04:00Z',
    });
    const add = deviceRegistryStatement(
      { kind: 'device-add', device },
      { ...context, signerKeyId: 'c'.repeat(64) },
    );
    expect(deviceApprovalStatementSchema.safeParse(add).success).toBe(true);
    expect(add.approvalId).not.toBe(enroll.approvalId);
    const remove = deviceRegistryStatement(
      { kind: 'device-remove', removedKeyId: device.keyId },
      { ...context, signerKeyId: 'c'.repeat(64) },
    );
    expect(deviceApprovalStatementSchema.safeParse(remove).success).toBe(true);
  });

  it('derives the key ID the Safe derives from the raw point', () => {
    const vector = {
      publicKey:
        'BDycC-Md16yhl-yFA6-ohSeeU5VSMRm6Boi8WI0yiHDVPh7ZLlTwsKgZXyID0zamZ_mv_FQKU7HSkFWo9fdt4vY',
      keyId: '76273516a125541e9f8f48cdaa5b632f80db8b0c92cb43fa56e1efc408dc3cbd',
    };
    expect(approvalDeviceKeyId(vector.publicKey)).toBe(vector.keyId);
  });
});

describe('the registry client', () => {
  // Every call goes to the route the Server registers, with the body the route parses.
  it('sends each call to its route and parses the answers', async () => {
    const { pairing } = relayed();
    const device = {
      keyId: 'c'.repeat(64),
      publicKey: publicKey(),
      label: 'Holger iPhone',
      personId: 'holger',
      addedAt: '2026-12-11T10:00:00Z',
      addedBy: { kind: 'first-use' },
    };
    const calls: { path: string; method: string | undefined; body: unknown }[] = [];
    const request = async (path: string, init: { method?: string; body?: unknown }) => {
      calls.push({
        path,
        method: init.method,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      const body =
        path === '/safe/approval-devices' && init.method === 'GET'
          ? { devices: [device], personId: 'holger' }
          : path === '/safe/approval-devices'
            ? { device }
            : path === '/safe/approval-device-pairings' && init.method === 'GET'
              ? { pairings: [pairing] }
              : { pairing };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const client = safeApprovalDevicesClient(request);
    const approval = { statement: {}, signature: 'x' } as never;

    expect((await client.list()).devices).toHaveLength(1);
    expect(await client.enroll({ enrollment: approval })).toMatchObject({ keyId: device.keyId });
    await client.remove(approval);
    await client.pairings.start({ label: 'Holger iPad', commitment: pairing.commitment });
    expect(await client.pairings.list()).toHaveLength(1);
    await client.pairings.get(pairing.id);
    await client.pairings.respond(pairing.id, {
      keyId: device.keyId,
      nonce: newPairingNonce(random),
    });
    await client.pairings.reveal(pairing.id, {
      publicKey: device.publicKey,
      nonce: newPairingNonce(random),
    });
    await client.pairings.approve(pairing.id, approval);
    await client.pairings.cancel(pairing.id);

    const base = '/safe/approval-device-pairings';
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /safe/approval-devices',
      'POST /safe/approval-devices',
      'POST /safe/approval-devices/remove',
      `POST ${base}`,
      `GET ${base}`,
      `GET ${base}/${pairing.id}`,
      `POST ${base}/${pairing.id}/response`,
      `POST ${base}/${pairing.id}/reveal`,
      `POST ${base}/${pairing.id}/approval`,
      `DELETE ${base}/${pairing.id}`,
    ]);
    expect(calls[2]!.body).toEqual({ approval });
    expect(calls[8]!.body).toEqual({ approval });
  });
});

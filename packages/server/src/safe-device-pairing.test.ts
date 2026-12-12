import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

import {
  deviceApprovalSigningText,
  devicePairingCommitmentPreimage,
  devicePairingDigits,
  devicePairingDigitsPreimage,
  type DeviceApprovalStatement,
  type DevicePairing,
  type DevicePairingReveal,
  type RegisteredApprovalDevice,
} from '@verity/secret-contracts';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { pairedRoutePolicy } from './paired-route-policy.js';
import { installSafeDevicePairing } from './safe-device-pairing.js';

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const nonce = () => randomBytes(32).toString('base64url');
const keyId = (name: string) => sha256(name);
const publicKey = () => Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString('base64url');

function registered(name: string, personId: string): RegisteredApprovalDevice {
  return {
    keyId: keyId(name),
    publicKey: publicKey(),
    label: name,
    personId,
    addedAt: '2026-12-11T10:00:00Z',
    addedBy: { kind: 'first-use' },
  };
}

/** A registered device with a real key, for the steps the relay checks signatures on. */
function signingDevice(name: string, personId: string) {
  const { publicKey: key, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = key.export({ format: 'jwk' });
  const raw = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, 'base64url'),
    Buffer.from(jwk.y!, 'base64url'),
  ]);
  const device: RegisteredApprovalDevice = {
    ...registered(name, personId),
    keyId: createHash('sha256').update(raw).digest('hex'),
    publicKey: raw.toString('base64url'),
  };
  const signWith = (statement: DeviceApprovalStatement) =>
    sign('sha256', Buffer.from(deviceApprovalSigningText(statement)), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
  return { device, signWith };
}

async function setup(devices: RegisteredApprovalDevice[]) {
  let clock = Date.parse('2026-12-11T10:00:00Z');
  const send = vi.fn(async () => ({ ticketsAccepted: 1, pruned: 0 }));
  const listDevicePushTokensForUsers = vi.fn(async (userIds?: readonly string[]) =>
    (userIds ?? []).map((userId) => ({
      userId,
      authTokenId: `auth-${userId}`,
      expoToken: `ExpoPushToken[${userId}]`,
      platform: 'ios' as const,
      createdAt: 0,
      updatedAt: 0,
    })),
  );
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', (request, _reply, done) => {
    const user = request.headers['x-test-user'];
    request.localUserId = typeof user === 'string' ? user : null;
    done();
  });
  installSafeDevicePairing(app, {
    registry: { list: async () => ({ devices }) as never },
    store: { listDevicePushTokensForUsers },
    sender: { send } as never,
    now: () => clock,
  });
  const call = async (personId: string | null, method: string, url: string, payload?: object) => {
    const response = await app.inject({
      method: method as 'GET',
      url,
      headers: personId === null ? {} : { 'x-test-user': personId },
      ...(payload === undefined ? {} : { payload }),
    });
    return { status: response.statusCode, body: response.body ? response.json() : undefined };
  };
  return {
    call,
    send,
    listDevicePushTokensForUsers,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

/** The new device's side: a key, its nonce, and the commitment it sends first. */
function newDevice(label: string) {
  const reveal: DevicePairingReveal = { publicKey: publicKey(), nonce: nonce() };
  return { label, reveal, commitment: sha256(devicePairingCommitmentPreimage(reveal)) };
}

const digits = (
  pairing: Pick<DevicePairing, 'label' | 'personId'>,
  reveal: DevicePairingReveal,
  response: { keyId: string; nonce: string },
) =>
  devicePairingDigits(
    sha256(
      devicePairingDigitsPreimage({
        device: { label: pairing.label, personId: pairing.personId },
        reveal,
        response,
      }),
    ),
  );

const base = '/safe/approval-device-pairings';

describe('device pairing relay', () => {
  it('lets only active accounts reach every pairing route', () => {
    for (const [method, url] of [
      ['POST', base],
      ['GET', base],
      ['GET', `${base}/:id`],
      ['POST', `${base}/:id/response`],
      ['POST', `${base}/:id/reveal`],
      ['POST', `${base}/:id/approval`],
      ['DELETE', `${base}/:id`],
    ] as const)
      expect(pairedRoutePolicy(method, url)).toEqual({ kind: 'active_user' });
  });

  it('relays one request to the same digits on both devices', async () => {
    const { device: iphone, signWith } = signingDevice('Holger iPhone', 'holger');
    const relay = await setup([iphone]);
    const ipad = newDevice('Holger iPad');

    expect((await relay.call(null, 'POST', base, ipad)).status).toBe(401);
    const started = await relay.call('holger', 'POST', base, {
      label: ipad.label,
      commitment: ipad.commitment,
    });
    expect(started.status).toBe(201);
    const id = started.body.pairing.id as string;
    expect(started.body.pairing).toMatchObject({ state: 'waiting', personId: 'holger' });
    // The person's own registered device is asked, nobody else's.
    expect(relay.listDevicePushTokensForUsers).toHaveBeenCalledWith(['holger']);
    expect(relay.send).toHaveBeenCalledOnce();
    // The requester chooses the label, so it never reaches a notification; and the app
    // lists open requests itself, so a replaced request is never the one it opens.
    const [notification] = relay.send.mock.calls[0] as unknown as [
      { body: string; data: Record<string, unknown> },
    ];
    expect(notification.body).not.toContain(ipad.label);
    expect(notification.data).toEqual({ kind: 'safe-approval-device-pairing' });

    expect((await relay.call('holger', 'GET', base)).body.pairings).toHaveLength(1);
    const response = { keyId: iphone.keyId, nonce: nonce() };
    expect((await relay.call('holger', 'POST', `${base}/${id}/response`, response)).status).toBe(
      200,
    );
    const revealed = await relay.call('holger', 'POST', `${base}/${id}/reveal`, ipad.reveal);
    expect(revealed.status).toBe(200);

    // Each side computes the digits from what it holds and what the relay gave it.
    const seenByIphone = (await relay.call('holger', 'GET', `${base}/${id}`)).body
      .pairing as Extract<DevicePairing, { state: 'revealed' }>;
    expect(sha256(devicePairingCommitmentPreimage(seenByIphone.reveal))).toBe(
      seenByIphone.commitment,
    );
    const onIphone = digits(seenByIphone, seenByIphone.reveal, response);
    const onIpad = digits({ label: ipad.label, personId: 'holger' }, ipad.reveal, {
      keyId: seenByIphone.response.keyId,
      nonce: seenByIphone.response.nonce,
    });
    expect(onIphone).toMatch(/^\d{6}$/u);
    expect(onIphone).toBe(onIpad);

    // Only a device-add by the answering device, for exactly this key and name, passes on.
    const approval = (fields: { label?: string; signer?: string; forged?: boolean }) => {
      const statement = {
        v: 1,
        kind: 'device-add',
        safe: 'a'.repeat(64),
        approvalId: randomBytes(16).toString('base64url'),
        deviceKeyId: fields.signer ?? iphone.keyId,
        issuedAt: '2026-12-11T10:00:00Z',
        expiresAt: '2026-12-11T10:05:00Z',
        device: {
          keyId: createHash('sha256')
            .update(Buffer.from(ipad.reveal.publicKey, 'base64url'))
            .digest('hex'),
          publicKey: ipad.reveal.publicKey,
          label: fields.label ?? ipad.label,
          personId: 'holger',
        },
      } as const;
      const signature =
        fields.forged === true ? randomBytes(64).toString('base64url') : signWith(statement);
      return { approval: { statement, signature } };
    };
    const url = `${base}/${id}/approval`;
    expect((await relay.call('holger', 'POST', url, approval({ label: 'Renamed' }))).status).toBe(
      400,
    );
    expect(
      (await relay.call('holger', 'POST', url, approval({ signer: keyId('other') }))).status,
    ).toBe(400);
    // A forged signature cannot fix the request, so nobody asked can block it with one.
    expect((await relay.call('holger', 'POST', url, approval({ forged: true }))).status).toBe(403);
    const approved = await relay.call('holger', 'POST', url, approval({}));
    expect(approved.status).toBe(200);
    expect(approved.body.pairing.state).toBe('approved');
    expect((await relay.call('holger', 'POST', url, approval({}))).status).toBe(409);
  });

  it('asks every registered device when the person has none yet', async () => {
    const relay = await setup([registered('Holger iPhone', 'holger'), registered('Ann', 'ann')]);
    const maya = newDevice('Maya Pixel');
    const started = await relay.call('maya', 'POST', base, {
      label: maya.label,
      commitment: maya.commitment,
    });
    expect(started.status).toBe(201);
    expect(relay.listDevicePushTokensForUsers).toHaveBeenCalledWith(['holger', 'ann']);
    expect((await relay.call('ann', 'GET', base)).body.pairings).toHaveLength(1);
    // Someone who has a device keeps requests to their own devices.
    const holgerIpad = newDevice('Holger iPad');
    await relay.call('holger', 'POST', base, {
      label: holgerIpad.label,
      commitment: holgerIpad.commitment,
    });
    expect((await relay.call('ann', 'GET', base)).body.pairings).toHaveLength(1);
    expect((await relay.call('holger', 'GET', base)).body.pairings).toHaveLength(2);
  });

  it('refuses answers that could change the digits after the fact', async () => {
    const iphone = registered('Holger iPhone', 'holger');
    const other = registered('Ann', 'ann');
    const relay = await setup([iphone, other]);
    const ipad = newDevice('Holger iPad');
    const { body } = await relay.call('holger', 'POST', base, {
      label: ipad.label,
      commitment: ipad.commitment,
    });
    const url = `${base}/${body.pairing.id as string}`;

    // Not asked, and not a device of the caller's own.
    expect(
      (await relay.call('ann', 'POST', `${url}/response`, { keyId: other.keyId, nonce: nonce() }))
        .status,
    ).toBe(404);
    expect(
      (
        await relay.call('holger', 'POST', `${url}/response`, {
          keyId: other.keyId,
          nonce: nonce(),
        })
      ).status,
    ).toBe(403);
    // No reveal before an answer: the key stays hidden until the random value is fixed.
    expect((await relay.call('holger', 'POST', `${url}/reveal`, ipad.reveal)).status).toBe(409);

    const first = { keyId: iphone.keyId, nonce: nonce() };
    expect((await relay.call('holger', 'POST', `${url}/response`, first)).status).toBe(200);
    expect(
      (await relay.call('holger', 'POST', `${url}/response`, { ...first, nonce: nonce() })).status,
    ).toBe(409);

    // A key other than the committed one is refused, and so is a second reveal.
    const swapped = { ...ipad.reveal, publicKey: publicKey() };
    expect((await relay.call('holger', 'POST', `${url}/reveal`, swapped)).status).toBe(400);
    expect((await relay.call('holger', 'POST', `${url}/reveal`, ipad.reveal)).status).toBe(200);
    expect((await relay.call('holger', 'POST', `${url}/reveal`, ipad.reveal)).status).toBe(409);
  });

  it('keeps one open request per person and drops it after five minutes', async () => {
    const relay = await setup([registered('Holger iPhone', 'holger')]);
    const start = async () => {
      const device = newDevice('Holger iPad');
      const { body } = await relay.call('holger', 'POST', base, {
        label: device.label,
        commitment: device.commitment,
      });
      return body.pairing.id as string;
    };
    const first = await start();
    const second = await start();
    // "Show new numbers" replaces the request but does not notify everyone again at once.
    expect(relay.send).toHaveBeenCalledOnce();
    expect((await relay.call('holger', 'GET', `${base}/${first}`)).status).toBe(404);
    expect((await relay.call('holger', 'GET', `${base}/${second}`)).status).toBe(200);
    relay.advance(5 * 60 * 1000);
    expect((await relay.call('holger', 'GET', `${base}/${second}`)).status).toBe(404);

    const third = await start();
    expect(relay.send).toHaveBeenCalledTimes(2);
    expect((await relay.call('holger', 'DELETE', `${base}/${third}`)).status).toBe(204);
    expect((await relay.call('holger', 'GET', base)).body.pairings).toEqual([]);
  });

  it('sends the first device of an instance to enroll directly', async () => {
    const relay = await setup([]);
    const device = newDevice('Holger iPhone');
    const started = await relay.call('holger', 'POST', base, {
      label: device.label,
      commitment: device.commitment,
    });
    expect(started.status).toBe(409);
    expect(relay.send).not.toHaveBeenCalled();
  });
});

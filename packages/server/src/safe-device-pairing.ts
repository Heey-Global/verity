import { createHash, randomBytes, verify } from 'node:crypto';

import {
  DEVICE_PAIRING_MAX_SECONDS,
  deviceApprovalSigningText,
  devicePairingApprovalSchema,
  devicePairingCommitmentPreimage,
  devicePairingIdSchema,
  devicePairingResponseSchema,
  devicePairingRevealSchema,
  devicePairingStartSchema,
  type DevicePairing,
  type DeviceSignedApproval,
} from '@verity/secret-contracts';
import type { EventStore } from '@verity/store';
import type { FastifyInstance, FastifyReply } from 'fastify';

import type { PushSender } from './push-sender.js';
import type { SafeApprovalDeviceClient } from './safe-approval-device-routes.js';

/**
 * Relays a request to add an approval device by comparing six digits (ADR 0038, "Adding a
 * device"). The Server only passes the steps along: the new device's commitment, a
 * registered device's random value, and the reveal. It never sees anything that would let
 * it choose the digits, and the Safe still decides by the two signatures it receives later
 * through `POST /safe/approval-devices`.
 *
 * Requests live in memory for at most {@link DEVICE_PAIRING_MAX_SECONDS}. A restart drops
 * them; the person then starts a new request, which they would after expiry anyway.
 *
 * The Server cannot tell which session of an account answers, so any of them can take up
 * a request first. That can only block a request, never choose the digits: the confirming
 * device computes them from the random value it generated itself, not from the one the
 * Server relays back, and stops when the relayed answer is not its own.
 */

type Pairing = {
  request: DevicePairing;
  /** The people whose registered devices may answer, fixed when the request starts. */
  confirmers: ReadonlySet<string>;
};

export interface SafeDevicePairingDeps {
  registry: Pick<SafeApprovalDeviceClient, 'list'>;
  store: Pick<EventStore, 'listDevicePushTokensForUsers'>;
  sender?: Pick<PushSender, 'send'> | undefined;
  onPushError?: (error: unknown) => void;
  now?: () => number;
}

const MAX_OPEN = 64;
/** A person who keeps starting requests notifies the confirmers at most this often; the
 *  requests still appear in their list. */
const NOTIFY_INTERVAL_MS = 30_000;

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Whether `approval` is signed by the raw P-256 point `publicKey`, as the Safe checks it. */
function signedBy(publicKey: string, approval: DeviceSignedApproval): boolean {
  const raw = Buffer.from(publicKey, 'base64url');
  if (raw.length !== 65 || raw[0] !== 4) return false;
  try {
    return verify(
      'sha256',
      Buffer.from(deviceApprovalSigningText(approval.statement)),
      {
        key: {
          kty: 'EC',
          crv: 'P-256',
          x: raw.subarray(1, 33).toString('base64url'),
          y: raw.subarray(33).toString('base64url'),
        },
        format: 'jwk',
        dsaEncoding: 'ieee-p1363',
      },
      Buffer.from(approval.signature, 'base64url'),
    );
  } catch {
    return false;
  }
}

export function installSafeDevicePairing(app: FastifyInstance, deps: SafeDevicePairingDeps) {
  const now = deps.now ?? Date.now;
  const pairings = new Map<string, Pairing>();
  const lastNotified = new Map<string, number>();

  const prune = () => {
    const at = now();
    for (const [id, pairing] of pairings)
      if (Date.parse(pairing.request.expiresAt) <= at) pairings.delete(id);
  };

  const person = (request: { localUserId: string | null }, reply: FastifyReply) => {
    if (request.localUserId == null) {
      void reply.code(401).send({ error: 'An authenticated account is required.' });
      return undefined;
    }
    return request.localUserId;
  };

  /** The request, if it is still open and the caller started it or may confirm it. */
  const visible = (id: string, personId: string): Pairing | undefined => {
    prune();
    if (!devicePairingIdSchema.safeParse(id).success) return undefined;
    const pairing = pairings.get(id);
    if (pairing === undefined) return undefined;
    return pairing.request.personId === personId || pairing.confirmers.has(personId)
      ? pairing
      : undefined;
  };

  const notFound = (reply: FastifyReply) =>
    reply.code(404).send({ error: 'This request has expired or does not exist.' });

  const notify = async (pairing: Pairing) => {
    if (deps.sender === undefined) return;
    const tokens = await deps.store.listDevicePushTokensForUsers([...pairing.confirmers]);
    if (tokens.length === 0) return;
    await deps.sender.send(
      {
        title: 'Confirm a new device',
        // Fixed text only: the label is the requester's to choose. The app loads the open
        // requests itself, so a request replaced meanwhile is still the one it shows.
        body: 'A new device wants to approve secrets. Open Verity to compare the numbers.',
        categoryId: 'safe-approval-device',
        data: { kind: 'safe-approval-device-pairing' },
        priority: 'high',
        sound: 'default',
      },
      tokens,
    );
  };

  app.post('/safe/approval-device-pairings', async (request, reply) => {
    const personId = person(request, reply);
    if (personId === undefined) return reply;
    const input = devicePairingStartSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'Invalid device request.' });

    let devices;
    try {
      ({ devices } = await deps.registry.list());
    } catch {
      return reply.code(503).send({ error: 'The Secret Safe device registry is unavailable.' });
    }
    if (devices.length === 0) {
      return reply
        .code(409)
        .send({ error: 'No device approves secrets yet. Set up this one directly.' });
    }
    // The person's own devices confirm; someone without one yet is confirmed by anyone
    // who has one. The Safe accepts any registered device's device-add, so this only
    // decides where the request appears.
    const own = devices.some((device) => device.personId === personId);
    const confirmers = new Set(own ? [personId] : devices.map((device) => device.personId));

    prune();
    // One open request per person: a new one, such as "Show new numbers", replaces it.
    for (const [id, pairing] of pairings)
      if (pairing.request.personId === personId) pairings.delete(id);
    if (pairings.size >= MAX_OPEN)
      return reply.code(429).send({ error: 'Too many open device requests. Try again later.' });

    const pairing: Pairing = {
      request: {
        id: randomBytes(16).toString('base64url'),
        personId,
        label: input.data.label,
        commitment: input.data.commitment,
        expiresAt: new Date(now() + DEVICE_PAIRING_MAX_SECONDS * 1000)
          .toISOString()
          .replace(/\.\d{3}Z$/u, 'Z'),
        state: 'waiting',
      },
      confirmers,
    };
    pairings.set(pairing.request.id, pairing);
    const at = now();
    for (const [id, sent] of lastNotified)
      if (at - sent >= NOTIFY_INTERVAL_MS) lastNotified.delete(id);
    if (!lastNotified.has(personId)) {
      lastNotified.set(personId, at);
      void notify(pairing).catch((error: unknown) => deps.onPushError?.(error));
    }
    reply.header('cache-control', 'no-store');
    return reply.code(201).send({ pairing: pairing.request });
  });

  /** Requests the caller's registered devices may confirm. */
  app.get('/safe/approval-device-pairings', async (request, reply) => {
    const personId = person(request, reply);
    if (personId === undefined) return reply;
    prune();
    reply.header('cache-control', 'no-store');
    return {
      pairings: [...pairings.values()]
        .filter((pairing) => pairing.confirmers.has(personId))
        .map((pairing) => pairing.request),
    };
  });

  app.get('/safe/approval-device-pairings/:id', async (request, reply) => {
    const personId = person(request, reply);
    if (personId === undefined) return reply;
    const pairing = visible((request.params as { id: string }).id, personId);
    if (pairing === undefined) return notFound(reply);
    reply.header('cache-control', 'no-store');
    return { pairing: pairing.request };
  });

  app.post('/safe/approval-device-pairings/:id/response', async (request, reply) => {
    const personId = person(request, reply);
    if (personId === undefined) return reply;
    const pairing = visible((request.params as { id: string }).id, personId);
    if (pairing === undefined || !pairing.confirmers.has(personId)) return notFound(reply);
    const input = devicePairingResponseSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'Invalid device response.' });
    // Only the first answer counts, so nobody can swap the random value afterwards.
    if (pairing.request.state !== 'waiting')
      return reply.code(409).send({ error: 'Another device already answered this request.' });

    let devices;
    try {
      ({ devices } = await deps.registry.list());
    } catch {
      return reply.code(503).send({ error: 'The Secret Safe device registry is unavailable.' });
    }
    const signer = devices.find((device) => device.keyId === input.data.keyId);
    if (signer === undefined || signer.personId !== personId) {
      return reply
        .code(403)
        .send({ error: 'Answer with a device of your own that approves secrets.' });
    }
    const { request: current } = pairing;
    if (pairings.get(current.id) !== pairing || Date.parse(current.expiresAt) <= now())
      return notFound(reply);
    if (current.state !== 'waiting')
      return reply.code(409).send({ error: 'Another device already answered this request.' });

    const answered: Pairing = {
      ...pairing,
      request: { ...current, state: 'answered', response: input.data },
    };
    pairings.set(current.id, answered);
    reply.header('cache-control', 'no-store');
    return { pairing: answered.request };
  });

  app.post('/safe/approval-device-pairings/:id/reveal', async (request, reply) => {
    const personId = person(request, reply);
    if (personId === undefined) return reply;
    const pairing = visible((request.params as { id: string }).id, personId);
    if (pairing === undefined || pairing.request.personId !== personId) return notFound(reply);
    const input = devicePairingRevealSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'Invalid device reveal.' });
    const { request: current } = pairing;
    if (current.state !== 'answered')
      return reply.code(409).send({ error: 'This request is not waiting for its key.' });
    // The confirming device checks this itself; refusing here only spares it a request
    // that can never match.
    if (sha256(devicePairingCommitmentPreimage(input.data)) !== current.commitment)
      return reply.code(400).send({ error: 'The key does not match this request.' });

    const revealed: Pairing = {
      ...pairing,
      request: { ...current, state: 'revealed', reveal: input.data },
    };
    pairings.set(current.id, revealed);
    reply.header('cache-control', 'no-store');
    return { pairing: revealed.request };
  });

  /**
   * The confirming device's signed device-add, after the person compared the digits. It
   * must name exactly the revealed key, the request's label and person, and be signed by
   * the device that answered; the new device then submits it with its own enrollment.
   */
  app.post('/safe/approval-device-pairings/:id/approval', async (request, reply) => {
    const personId = person(request, reply);
    if (personId === undefined) return reply;
    const pairing = visible((request.params as { id: string }).id, personId);
    if (pairing === undefined || !pairing.confirmers.has(personId)) return notFound(reply);
    const input = devicePairingApprovalSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'Invalid device approval.' });
    const { request: current } = pairing;
    if (current.state !== 'revealed')
      return reply.code(409).send({ error: 'This request is not waiting for an approval.' });
    const { statement } = input.data.approval;
    if (
      statement.kind !== 'device-add' ||
      statement.deviceKeyId !== current.response.keyId ||
      statement.device.publicKey !== current.reveal.publicKey ||
      statement.device.label !== current.label ||
      statement.device.personId !== current.personId ||
      statement.device.keyId !==
        createHash('sha256')
          .update(Buffer.from(current.reveal.publicKey, 'base64url'))
          .digest('hex')
    )
      return reply.code(400).send({ error: 'The approval does not match this request.' });
    // Only the answering device's real signature fixes the request, so nobody else who was
    // asked can end it with a forged one the Safe would refuse.
    let devices;
    try {
      ({ devices } = await deps.registry.list());
    } catch {
      return reply.code(503).send({ error: 'The Secret Safe device registry is unavailable.' });
    }
    const signer = devices.find((device) => device.keyId === statement.deviceKeyId);
    if (
      signer === undefined ||
      signer.personId !== personId ||
      !signedBy(signer.publicKey, input.data.approval)
    )
      return reply.code(403).send({ error: 'Approve with the device that answered this request.' });
    if (pairings.get(current.id) !== pairing || Date.parse(current.expiresAt) <= now())
      return notFound(reply);

    const approved: Pairing = {
      ...pairing,
      request: { ...current, state: 'approved', approval: input.data.approval },
    };
    pairings.set(current.id, approved);
    reply.header('cache-control', 'no-store');
    return { pairing: approved.request };
  });

  /** Cancel or deny: the person who started it, or anyone asked to confirm it. */
  app.delete('/safe/approval-device-pairings/:id', async (request, reply) => {
    const personId = person(request, reply);
    if (personId === undefined) return reply;
    const pairing = visible((request.params as { id: string }).id, personId);
    if (pairing === undefined) return notFound(reply);
    pairings.delete(pairing.request.id);
    return reply.code(204).send();
  });
}

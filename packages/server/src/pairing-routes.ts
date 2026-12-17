import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  browserOriginAllowed,
  clearBrowserSession,
  setBrowserSession,
  requestCredential,
  type AuthTokenRegistry,
} from './auth.js';
import { DevicePairingRejectedError, type DevicePairingManager } from './device-pairing.js';
import {
  bindingProofMessage,
  enrollmentProofMessage,
  installationProofSchema,
  verifyInstallationProof,
} from './installation-proof.js';
import { createUnlockThrottle } from './unlock-throttle.js';

export interface PairingRouteDeps {
  devicePairing?: DevicePairingManager | undefined;
  browserRequestOrigin?: ((request: FastifyRequest) => string | undefined) | undefined;
  authRegistry?: AuthTokenRegistry | undefined;
}

const pairingRedeemBody = z.object({ code: z.string().min(32).max(128) }).strict();
const pairingIdentityQuery = z.object({ challenge: z.string().min(32).max(128) }).strict();
const pairingEnrollBody = z
  .object({
    code: z.string().min(32).max(128),
    enrollmentId: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
    deviceLabel: z.string().trim().min(1).max(100).optional(),
    // Optional: older apps and browsers pair without one, and stay separate entries.
    installation: installationProofSchema.optional(),
  })
  .strict();
const deviceParams = z.object({ id: z.string().min(1).max(128) });
// Same bound as the label a device supplies at enrollment, so a rename cannot
// produce a name that pairing itself would have refused.
const deviceRenameBody = z.object({ label: z.string().trim().min(1).max(100) }).strict();

/** Installer pairing and signed Server-identity challenge routes. */
export function registerPairingRoutes(app: FastifyInstance, deps: PairingRouteDeps): void {
  // Redemption and enrollment take pre-auth guesses at one-shot codes. The
  // codes are 256-bit and compared timing-safely, so guessing cannot succeed —
  // this throttle exists so that property never silently becomes the only
  // defence (e.g. a future shorter human-typable code format).
  const pairingThrottle = createUnlockThrottle();
  const rejectThrottled = (reply: FastifyReply, retryAfterMs: number | undefined): unknown => {
    if (retryAfterMs !== undefined)
      reply.header('retry-after', String(Math.ceil(retryAfterMs / 1000)));
    reply.code(429);
    return { error: 'too many attempts — try again later' };
  };
  // Register both routes even when pairing is not wired. The lockout declaration
  // depends on these paths always existing so another device can obtain a bearer.
  app.get('/pair/identity', (request, reply) => {
    if (deps.devicePairing === undefined) {
      reply.code(404);
      return { error: 'not found' };
    }
    try {
      const { challenge } = pairingIdentityQuery.parse(request.query);
      return {
        ...deps.devicePairing.identity(),
        ...deps.devicePairing.signChallenge(challenge),
        // Tells clients they may send an installation proof when they enroll;
        // older servers refuse the unknown field, so clients ask first.
        installationProof: 1,
      };
    } catch (error) {
      if (error instanceof DevicePairingRejectedError) {
        reply.code(400);
        return { error: error.message };
      }
      throw error;
    }
  });

  app.post('/pair/redeem', { bodyLimit: 1_024 }, (request, reply) => {
    if (deps.devicePairing === undefined) {
      reply.code(404);
      return { error: 'not found' };
    }
    const gate = pairingThrottle.check(request.ip);
    if (!gate.allowed) return rejectThrottled(reply, gate.retryAfterMs);
    try {
      const redeemed = deps.devicePairing.redeem(pairingRedeemBody.parse(request.body).code);
      pairingThrottle.recordSuccess(request.ip);
      return redeemed;
    } catch (error) {
      if (error instanceof DevicePairingRejectedError) {
        pairingThrottle.recordFailure(request.ip);
        reply.code(401);
        return { error: error.message };
      }
      throw error;
    }
  });

  const enroll = (browser: boolean) => async (request: FastifyRequest, reply: FastifyReply) => {
    if (browser && !browserOriginAllowed(request, deps.browserRequestOrigin?.(request)))
      return reply.code(403).send({ error: 'invalid origin' });
    const registry = deps.authRegistry;
    const pairing = deps.devicePairing;
    if (registry === undefined || pairing === undefined) {
      return reply.code(404).send({ error: 'not found' });
    }
    const gate = pairingThrottle.check(request.ip);
    if (!gate.allowed) return rejectThrottled(reply, gate.retryAfterMs);
    const { code, enrollmentId, deviceLabel, installation } = pairingEnrollBody.parse(request.body);
    const credential = pairing.enrollmentCredential(code, enrollmentId);
    if (registry.resolveId(credential.token) === credential.id) {
      if (browser !== registry.isBrowserToken(credential.token))
        return reply
          .code(409)
          .send({ error: 'invitation already enrolled a different device type' });
      pairingThrottle.recordSuccess(request.ip);
      if (browser) setBrowserSession(reply, credential.token);
      return browser
        ? { tokenId: credential.id }
        : { token: credential.token, tokenId: credential.id };
    }
    // A proof that does not verify is dropped, not refused: the key only counts
    // once proven, and refusing would leave an installation whose proof keeps
    // failing (a mismatched server id, a client bug) unable to pair at all.
    const provenKey =
      installation !== undefined &&
      verifyInstallationProof(
        installation,
        enrollmentProofMessage({
          serverId: pairing.identity().serverId,
          enrollmentId,
          code,
          browser,
        }),
      )
        ? installation.publicKey
        : null;
    if (installation !== undefined && provenKey === null)
      request.log.warn('pairing installation proof did not verify; pairing without it');
    const invitation = pairing.claimInvitation(code);
    if (invitation === undefined) {
      pairingThrottle.recordFailure(request.ip);
      return reply.code(401).send({ error: 'invalid or expired pairing invitation' });
    }
    try {
      const enrolled = await registry.register(
        credential.token,
        credential.id,
        deviceLabel ?? null,
        browser,
        provenKey,
      );
      pairingThrottle.recordSuccess(request.ip);
      if (browser) setBrowserSession(reply, enrolled.token);
      return browser ? { tokenId: enrolled.id } : { token: enrolled.token, tokenId: enrolled.id };
    } catch (error) {
      invitation.release();
      throw error;
    }
  };
  app.post('/pair/enroll', { bodyLimit: 1024 }, enroll(false));
  app.post('/pair/enroll/browser', { bodyLimit: 1024 }, enroll(true));

  app.get('/auth/session', (request, reply) => {
    reply.header('cache-control', 'no-store');
    const credential = requestCredential(request);
    const tokenId = deps.authRegistry?.resolveId(credential);
    if (tokenId === undefined) return reply.code(401).send({ error: 'unauthorized' });
    return {
      authenticated: true,
      tokenId,
      userId: deps.authRegistry?.resolveUserId(credential),
      ...deps.devicePairing?.identity(),
    };
  });
  app.post('/auth/logout', async (request, reply) => {
    const id = deps.authRegistry?.resolveId(requestCredential(request));
    if (id !== undefined) await deps.authRegistry?.revoke(id);
    clearBrowserSession(reply);
    return reply.code(204).send();
  });

  app.get('/devices', async (request, reply) => {
    const registry = deps.authRegistry;
    if (registry === undefined || !registry.isEnabled()) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const currentId = registry.resolveId(requestCredential(request));
    if (currentId === undefined) return reply.code(401).send({ error: 'unauthorized' });
    return {
      devices: (await registry.list()).map((device) => ({
        ...device,
        isCurrent: device.id === currentId,
      })),
    };
  });

  // A device paired before installation keys existed binds its key once, from a
  // valid credential and signed over its own id. A bound key is never replaced:
  // whoever holds a token must not be able to re-home another installation.
  app.post('/devices/current/installation-key', { bodyLimit: 1_024 }, async (request, reply) => {
    const registry = deps.authRegistry;
    if (registry === undefined || !registry.isEnabled()) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const deviceId = registry.resolveId(requestCredential(request));
    if (deviceId === undefined) return reply.code(401).send({ error: 'unauthorized' });
    if (deps.devicePairing === undefined) {
      // Not a final answer like a bound key: the client asks again on a later launch.
      return reply.code(404).send({ error: 'device pairing is not configured' });
    }
    const proof = installationProofSchema.parse(request.body);
    const message = bindingProofMessage({
      serverId: deps.devicePairing.identity().serverId,
      deviceId,
    });
    if (!verifyInstallationProof(proof, message)) {
      return reply.code(400).send({ error: 'invalid installation proof' });
    }
    if (!(await registry.bindInstallationKey(deviceId, proof.publicKey))) {
      return reply.code(409).send({ error: 'an installation key is already bound' });
    }
    return reply.code(204).send();
  });

  app.post('/devices/pairing-invitations', async (request, reply) => {
    const registry = deps.authRegistry;
    if (
      registry === undefined ||
      !registry.isEnabled() ||
      registry.resolveId(requestCredential(request)) === undefined
    ) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    if (deps.devicePairing === undefined) {
      return reply.code(409).send({ error: 'device pairing is not configured' });
    }
    return deps.devicePairing.issueInvitation();
  });

  // Rename any paired device, this one included: the label is set once at
  // enrollment from the platform's generic device name, so a household of iPads
  // is four identical rows until the operator can tell them apart.
  app.patch('/devices/:id', { bodyLimit: 1_024 }, async (request, reply) => {
    const registry = deps.authRegistry;
    if (registry === undefined || !registry.isEnabled()) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    if (registry.resolveId(requestCredential(request)) === undefined) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const { id } = deviceParams.parse(request.params);
    const { label } = deviceRenameBody.parse(request.body);
    if (!(await registry.rename(id, label))) {
      return reply.code(404).send({ error: 'device not found' });
    }
    return reply.code(204).send();
  });

  app.delete('/devices/:id', async (request, reply) => {
    const registry = deps.authRegistry;
    if (registry === undefined || !registry.isEnabled()) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const { id } = deviceParams.parse(request.params);
    const currentId = registry.resolveId(requestCredential(request));
    if (currentId === undefined) return reply.code(401).send({ error: 'unauthorized' });
    if (id === currentId) {
      return reply.code(409).send({ error: 'the current device cannot revoke itself' });
    }
    if (!(await registry.revoke(id))) return reply.code(404).send({ error: 'device not found' });
    return reply.code(204).send();
  });
}

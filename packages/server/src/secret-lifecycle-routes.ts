import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  createKeyVerifier,
  deriveKeyFromPassword,
  generateSalt,
  keyMatchesVerifier,
  type EventStore,
  type SealableSecretCipher,
} from '@verity/store';
import type { SecretStatus } from './attention.js';
import {
  browserOriginAllowed,
  cookieCredential,
  setBrowserSession,
  requestCredential,
  type AuthTokenRegistry,
} from './auth.js';
import type { DevicePairingManager } from './device-pairing.js';
import { createUnlockThrottle } from './unlock-throttle.js';

const deviceLabelField = z.string().trim().min(1).max(100).optional();

// Unlock keeps the historical floor so an existing shorter password can still
// open the store; only initialization applies the stronger new-password policy.
const secretUnlockBody = z.object({
  password: z.string().min(8).max(1024),
  deviceLabel: deviceLabelField,
});

const secretInitBody = z.object({
  password: z
    .string()
    .min(12)
    .max(1024)
    .refine((password) => new Set(password).size >= 5, {
      message: 'password is too weak (use a longer, more varied passphrase)',
    }),
  deviceLabel: deviceLabelField,
});

/** Registers the shared at-rest-encryption status surface. */
export interface SecretLifecycleRouteDeps {
  store: Pick<EventStore, 'insertSecretKeyMetaIfAbsent' | 'getSecretKeyMeta'>;
  readStatus: () => Promise<SecretStatus>;
  secretCipher?: SealableSecretCipher | undefined;
  devicePairing?: DevicePairingManager | undefined;
  browserRequestOrigin?: ((request: FastifyRequest) => string | undefined) | undefined;
  authRegistry?: AuthTokenRegistry | undefined;
  unlockClientIdentity?: ((request: FastifyRequest) => string | undefined) | undefined;
  onSecretUnlocked?: (() => Promise<void>) | undefined;
  recoverQueuedTurns: (reason: 'secret-init' | 'secret-unlock') => void;
}

function createDeviceTokenMinter(
  authRegistry: AuthTokenRegistry | undefined,
): (label: string | undefined) => Promise<{ token: string; tokenId: string } | undefined> {
  return async (label) => {
    if (authRegistry === undefined) return undefined;
    authRegistry.enable();
    const minted = await authRegistry.mint(label ?? null);
    return { token: minted.token, tokenId: minted.id };
  };
}

/** Registers status, initialization, and unlock for the encrypted secret store. */
export function registerSecretLifecycleRoutes(
  app: FastifyInstance,
  deps: SecretLifecycleRouteDeps,
): void {
  const unlockThrottle = createUnlockThrottle();
  const mintDeviceToken = createDeviceTokenMinter(deps.authRegistry);
  // scrypt runs off the event loop, but every invocation still occupies a
  // libuv worker and about 64 MB. Serialize pre-auth derivations so a concurrent
  // burst cannot queue work faster than the failure throttle can observe it.
  let passwordDerivationInFlight = false;

  const acquirePasswordDerivation = (): (() => void) | undefined => {
    if (passwordDerivationInFlight) return undefined;
    passwordDerivationInFlight = true;
    return () => {
      passwordDerivationInFlight = false;
    };
  };

  const rejectBusyDerivation = (reply: FastifyReply) => {
    reply.header('retry-after', '1');
    reply.code(429);
    return { error: 'password verification is busy — try again later' };
  };

  app.get('/secret/status', async (): Promise<{ status: SecretStatus }> => ({
    status: await deps.readStatus(),
  }));

  const initialize = (browser: boolean) => async (request: FastifyRequest, reply: FastifyReply) => {
    if (browser && !browserOriginAllowed(request, deps.browserRequestOrigin?.(request)))
      return reply.code(403).send({ error: 'invalid origin' });
    // Keep this pre-auth body far below the media-sized global limit so an
    // unauthenticated caller cannot make the server buffer tens of megabytes.
    const cipher = deps.secretCipher;
    if (cipher === undefined) {
      reply.code(409);
      return { error: 'secret store is not managed by this deployment' };
    }
    // Initialization shares the unlock throttle: this route is pre-auth, and
    // without it the scrypt derivation below is an unauthenticated CPU and
    // memory sink (~100 ms, ~64 MB per call) wherever pairing is not wired.
    const throttleIdentity = deps.unlockClientIdentity?.(request) ?? request.ip;
    const gate = unlockThrottle.check(throttleIdentity);
    if (!gate.allowed) {
      if (gate.retryAfterMs !== undefined)
        reply.header('retry-after', String(Math.ceil(gate.retryAfterMs / 1000)));
      reply.code(429);
      return { error: 'too many attempts — try again later' };
    }
    const { password, deviceLabel } = secretInitBody.parse(request.body);
    // Re-initializing an open store would derive a different key than the one
    // its existing secrets use; re-keying is a separate operation.
    if (!cipher.isSealed()) {
      reply.code(409);
      return { error: 'secret store is already unlocked' };
    }
    const releaseDerivation = acquirePasswordDerivation();
    if (releaseDerivation === undefined) return rejectBusyDerivation(reply);
    if (deps.devicePairing !== undefined) {
      const bootstrap = request.headers['x-verity-pairing'];
      if (typeof bootstrap !== 'string' || !deps.devicePairing.consumeBootstrap(bootstrap)) {
        releaseDerivation();
        unlockThrottle.recordFailure(throttleIdentity);
        reply.code(401);
        return { error: 'valid device pairing is required' };
      }
    }
    const salt = generateSalt();
    let key: string;
    try {
      key = await deriveKeyFromPassword(password, salt);
    } finally {
      releaseDerivation();
    }
    const won = await deps.store.insertSecretKeyMetaIfAbsent({
      salt,
      verifier: createKeyVerifier(key),
    });
    // The atomic insert closes the first-run race: the loser must never unlock
    // the store using its divergent key.
    if (!won) {
      unlockThrottle.recordFailure(throttleIdentity);
      reply.code(409);
      return { error: 'a master password is already set — use /secret/unlock' };
    }
    cipher.unlock(key);
    // Arm authentication before deferred activation. If activation fails, no
    // token is minted and protected routes remain inaccessible.
    deps.authRegistry?.enable();
    try {
      await deps.onSecretUnlocked?.();
    } catch (error: unknown) {
      request.log.error({ err: error }, 'Post-unlock activation failed');
      // Initialization persisted the verifier but issued no token. Re-seal so
      // /secret/unlock remains the sole retryable recovery path.
      cipher.seal();
      reply.code(503);
      return { error: 'secret store unlocked, but broker activation is still pending' };
    }
    // Mint only after every deferred authority is active; otherwise a failed
    // activation could orphan a valid device token.
    deps.authRegistry?.enable();
    const auth =
      browser && deps.authRegistry !== undefined
        ? await deps.authRegistry
            .mint(deviceLabel ?? null, true)
            .then(({ token, id }) => ({ token, tokenId: id }))
        : await mintDeviceToken(deviceLabel);
    if (browser && auth !== undefined) setBrowserSession(reply, auth.token);
    unlockThrottle.recordSuccess(throttleIdentity);
    deps.recoverQueuedTurns('secret-init');
    return { status: 'unlocked' as const, ...(browser ? { tokenId: auth?.tokenId } : auth) };
  };

  // The credential a caller already holds for this route's kind of client: an
  // app's device bearer on /secret/unlock, the browser session cookie on
  // /secret/unlock/browser. A paired client that proves itself keeps that
  // credential — minting another listed the same phone again after every
  // manual unlock, with the replaced entry left behind as an inactive duplicate.
  // The kinds never stand in for each other: an expiring browser session must
  // not yield a device bearer that never expires, nor a device bearer a cookie.
  const heldCredential = (
    request: FastifyRequest,
    browser: boolean,
  ): { token: string; tokenId: string } | undefined => {
    const registry = deps.authRegistry;
    const cookie = cookieCredential(request);
    const token = browser ? cookie : cookie === undefined ? requestCredential(request) : undefined;
    const tokenId = registry?.resolveId(token);
    if (token === undefined || tokenId === undefined) return undefined;
    if (registry?.isBrowserToken(token) !== browser) return undefined;
    return { token, tokenId };
  };

  const unlock = (browser: boolean) => async (request: FastifyRequest, reply: FastifyReply) => {
    if (browser && !browserOriginAllowed(request, deps.browserRequestOrigin?.(request)))
      return reply.code(403).send({ error: 'invalid origin' });
    // This route is also pre-auth, so it receives the same tight body limit as
    // initialization instead of inheriting the media-sized global limit.
    const cipher = deps.secretCipher;
    if (cipher === undefined) {
      reply.code(409);
      return { error: 'secret store is not managed by this deployment' };
    }
    if (deps.devicePairing !== undefined) {
      const bootstrap = request.headers['x-verity-pairing'];
      if (heldCredential(request, browser) === undefined && typeof bootstrap !== 'string') {
        reply.code(401);
        return { error: 'valid device pairing is required' };
      }
    }
    // Reject locked-out clients before the expensive password derivation.
    const throttleIdentity = deps.unlockClientIdentity?.(request) ?? request.ip;
    const gate = unlockThrottle.check(throttleIdentity);
    if (!gate.allowed) {
      if (gate.retryAfterMs !== undefined)
        reply.header('retry-after', String(Math.ceil(gate.retryAfterMs / 1000)));
      reply.code(429);
      return { error: 'too many attempts — try again later' };
    }
    const { password, deviceLabel } = secretUnlockBody.parse(request.body);
    const meta = await deps.store.getSecretKeyMeta();
    if (meta === undefined) {
      reply.code(409);
      return { error: 'no master password set — use /secret/init' };
    }
    const releaseDerivation = acquirePasswordDerivation();
    if (releaseDerivation === undefined) return rejectBusyDerivation(reply);
    let key: string;
    try {
      key = await deriveKeyFromPassword(password, meta.salt);
    } finally {
      releaseDerivation();
    }
    if (!keyMatchesVerifier(key, meta.verifier)) {
      unlockThrottle.recordFailure(throttleIdentity);
      reply.code(401);
      return { error: 'incorrect master password' };
    }
    // Consume the one-shot bootstrap only after password verification, so an
    // unauthenticated guess cannot burn a valid pairing attempt.
    const held = heldCredential(request, browser);
    // Whether this unlock is allowed to enroll a credential at all: a consumed
    // pairing code, or no pairing in this deployment. Otherwise only the held
    // credential authorizes it, and nothing new may be minted on its strength.
    let mayEnroll = deps.devicePairing === undefined;
    if (deps.devicePairing !== undefined && held === undefined) {
      const bootstrap = request.headers['x-verity-pairing'];
      if (!deps.devicePairing.consumeBootstrap(bootstrap as string)) {
        unlockThrottle.recordFailure(throttleIdentity);
        reply.code(401);
        return { error: 'valid device pairing is required' };
      }
      mayEnroll = true;
    }
    unlockThrottle.recordSuccess(throttleIdentity);
    cipher.unlock(key);
    try {
      await deps.onSecretUnlocked?.();
    } catch (error: unknown) {
      request.log.error({ err: error }, 'Post-unlock activation failed');
      cipher.seal();
      reply.code(503);
      return { error: 'secret store unlocked, but broker activation is still pending' };
    }
    // Enroll the device only after broker activation succeeds.
    deps.authRegistry?.enable();
    // Re-read: the held credential may have been revoked while the password was
    // derived and the broker activated. A revoked device must not come back with
    // a fresh credential minted on the strength of the one just taken away.
    const stillHeld = held === undefined ? undefined : heldCredential(request, browser);
    if (stillHeld === undefined && !mayEnroll) {
      // The store is open for everyone else by now; queued turns must not wait
      // for an unrelated later unlock just because this caller was refused.
      deps.recoverQueuedTurns('secret-unlock');
      reply.code(401);
      return { error: 'valid device pairing is required' };
    }
    const auth =
      stillHeld ??
      (browser && deps.authRegistry !== undefined
        ? await deps.authRegistry
            .mint(deviceLabel ?? null, true)
            .then(({ token, id }) => ({ token, tokenId: id }))
        : await mintDeviceToken(deviceLabel));
    if (browser && auth !== undefined) setBrowserSession(reply, auth.token);
    deps.recoverQueuedTurns('secret-unlock');
    return { status: 'unlocked' as const, ...(browser ? { tokenId: auth?.tokenId } : auth) };
  };
  app.post('/secret/init', { bodyLimit: 4096 }, initialize(false));
  app.post('/secret/init/browser', { bodyLimit: 4096 }, initialize(true));
  app.post('/secret/unlock', { bodyLimit: 4096 }, unlock(false));
  app.post('/secret/unlock/browser', { bodyLimit: 4096 }, unlock(true));
}

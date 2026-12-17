// Control-plane API authentication (audit C1). The master password is the single
// entry point: proving it (via /secret/init | /secret/unlock) mints a per-device
// bearer token that every other route then requires. Tokens are high-entropy
// random strings; only their SHA-256 hash is persisted (packages/store
// `auth_tokens`), so a DB read yields no usable credential and the raw token
// lives only in the device keychain.
//
// The registry keeps an in-memory Set of valid hashes seeded from the store at
// startup, so the per-request gate is an O(1) Set lookup with no DB round-trip.
// It survives restarts (Variant B, per-device tokens): the hashes reload from
// the durable table, so a device does not re-authenticate on every server boot —
// only when its token is revoked or the master password changes.
import type { FastifyRequest, FastifyReply } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';

/** 256-bit token — overwhelming brute-force margin, so a fast SHA-256 hash (no
 *  salt/KDF) is sufficient at rest: there is nothing to grind. */
const TOKEN_BYTES = 32;
/** Opaque public handle for listing/revoking a device without touching the token. */
const ID_BYTES = 9;

/** SHA-256 hex of a raw token — the value stored and matched by the gate. */
export function hashAuthToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Pull the token out of an `Authorization: Bearer <token>` header. */
export function bearerToken(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const value = header.trim();
  if (value.length < 8 || value.slice(0, 6).toLowerCase() !== 'bearer' || value[6] !== ' ') {
    return undefined;
  }
  let tokenStart = 7;
  while (value[tokenStart] === ' ') tokenStart += 1;
  return tokenStart < value.length ? value.slice(tokenStart) : undefined;
}

export const BROWSER_SESSION_COOKIE = '__Host-verity_session';
export const BROWSER_SESSION_IDLE_MS = 30 * 24 * 60 * 60_000;

export function cookieCredential(request: Pick<FastifyRequest, 'headers'>): string | undefined {
  const cookies = request.headers.cookie?.split(';') ?? [];
  const matching = cookies
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${BROWSER_SESSION_COOKIE}=`));
  if (matching.length !== 1) return undefined;
  const token = matching[0]?.slice(BROWSER_SESSION_COOKIE.length + 1);
  return token !== undefined && /^(?:[A-Za-z0-9_-]{43}|[A-Za-z0-9_-]{86})$/.test(token)
    ? token
    : undefined;
}

export function requestCredential(request: Pick<FastifyRequest, 'headers'>): string | undefined {
  return bearerToken(request.headers.authorization) ?? cookieCredential(request);
}

export function browserOriginAllowed(
  request: Pick<FastifyRequest, 'headers' | 'protocol'>,
  trustedOrigin?: string,
): boolean {
  return (
    request.headers.origin === (trustedOrigin ?? `${request.protocol}://${request.headers.host}`)
  );
}

export function setBrowserSession(reply: FastifyReply, token: string): void {
  reply.header(
    'set-cookie',
    `${BROWSER_SESSION_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${BROWSER_SESSION_IDLE_MS / 1000}`,
  );
  reply.header('cache-control', 'no-store');
}

export function clearBrowserSession(reply: FastifyReply): void {
  reply.header(
    'set-cookie',
    `${BROWSER_SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`,
  );
}

/** Decide whether a WebSocket upgrade may proceed given an optional Origin
 *  allowlist and the request's `Origin` header (anti-CSWSH, defence-in-depth).
 *  Permissive by design: no allowlist configured → always allowed; a MISSING
 *  Origin (native clients don't send one, and a browser CSWSH always does) →
 *  allowed. Only a PRESENT Origin absent from a non-empty allowlist is refused. */
export function wsOriginAllowed(
  allowedOrigins: readonly string[] | undefined,
  origin: string | undefined,
): boolean {
  if (allowedOrigins === undefined || allowedOrigins.length === 0) return true;
  if (origin === undefined) return true;
  return allowedOrigins.includes(origin);
}

/** The slice of the store the registry needs — kept structural so the registry
 *  is trivially unit-testable without a real database. */
export interface AuthTokenStore {
  listAuthTokens(): Promise<
    Array<{
      id: string;
      userId: string;
      tokenHash: string;
      label?: string | null;
      createdAt?: number;
      lastSeenAt?: number | null;
      expiresAt?: number | null;
      installationKey?: string | null;
      pendingUntil?: number | null;
    }>
  >;
  insertAuthToken(record: {
    id: string;
    tokenHash: string;
    label?: string | null;
    userId?: string;
    expiresAt?: number | null;
    installationKey?: string | null;
    pendingUntil?: number | null;
  }): Promise<string>;
  deleteAuthToken(id: string): Promise<boolean>;
  renameAuthToken(id: string, label: string): Promise<boolean>;
  touchAuthToken(id: string, expiresAt?: number): Promise<void>;
  /** Confirm a pending pairing and delete the older entries it replaces, atomically. */
  confirmAuthToken(
    id: string,
  ): Promise<
    | { confirmed: true; replacedIds: string[] }
    | { confirmed: false; reason: 'missing' | 'expired' | 'already-confirmed' }
  >;
  setAuthTokenInstallationKey(
    id: string,
    installationKey: string,
  ): Promise<{ bound: boolean; replacedIds: string[] }>;
  deleteLapsedPendingAuthTokens(): Promise<string[]>;
}

interface MintedAuthToken {
  /** The RAW bearer token — returned to the device exactly once, never re-derivable. */
  token: string;
  /** The token's opaque public id (for later revocation). */
  id: string;
}

interface PairedDevice {
  id: string;
  label: string | null;
  createdAt: number;
  /** When this device last made an authenticated request, to within
   *  {@link TOUCH_INTERVAL_MS}. Null for a device that has not been seen since
   *  the server learned to stamp it — including one paired but never used. */
  lastSeenAt: number | null;
  /** When a pairing that has not made its first request yet lapses; null once used. */
  pendingUntil: number | null;
}

/** How long a new pairing may wait for its first authenticated request. A pairing
 *  that never connects (an abandoned scan, an app killed mid-setup) lapses then;
 *  the entry it would have replaced keeps working throughout. */
export const PENDING_PAIRING_MS = 24 * 60 * 60_000;

/** How stale a device's `last_seen_at` may get before the gate writes it again.
 *  The gate runs on EVERY authenticated request, so an unthrottled stamp would
 *  put a row update behind each one; five minutes keeps the display honest at
 *  the granularity it is read ("Active 10 minutes ago") for at most a dozen
 *  writes an hour per device. */
const TOUCH_INTERVAL_MS = 5 * 60_000;

export interface AuthTokenRegistry {
  /** True when the gate should ENFORCE auth. Off until a master password exists
   *  (env-key/headless deployments have no interactive credential to gate with). */
  isEnabled(): boolean;
  dispose?(): void;
  /** Turn enforcement on — called once, right after the first /secret/init. */
  enable(): void;
  /** Does this raw bearer token match a known device? Constant-margin: the token
   *  is 256-bit random, so a plain Map lookup is not a useful timing oracle. */
  verify(token: string | undefined | null): boolean;
  /** Resolve a verified raw token to Verity's opaque paired-device handle. */
  resolveId(token: string | undefined | null): string | undefined;
  /** The local user bound to a verified device token. */
  resolveUserId(token: string | undefined | null): string | undefined;
  isBrowserToken(token: string | undefined | null): boolean;
  /** Whether a paired-device handle is still active, for delayed policy rechecks. */
  isKnownId?(id: string): boolean;
  /** Mint a new device token, persist its hash, and return the raw token once. */
  mint(label?: string | null, browser?: boolean): Promise<MintedAuthToken>;
  /** Pair a device to one person, such as a member who joined through an invitation. */
  mintFor(userId: string, label: string | null): Promise<MintedAuthToken>;
  /** Enroll a paired device. It stays pending until its first authenticated
   *  request, which replaces older entries holding the same proven installation key. */
  register(
    token: string,
    id: string,
    label?: string | null,
    browser?: boolean,
    installationKey?: string | null,
  ): Promise<MintedAuthToken>;
  /** Bind a proven installation key to a device that has none yet. */
  bindInstallationKey(id: string, installationKey: string): Promise<boolean>;
  /** Load a token already persisted atomically with its enrollment. */
  adoptPersisted(token: string, id: string, userId: string): Promise<void>;
  list(): Promise<PairedDevice[]>;
  /** Give a paired device a new display name. False when no such device. */
  rename(id: string, label: string): Promise<boolean>;
  /** Record that this token was just used. Fire-and-forget and throttled to one
   *  write per {@link TOUCH_INTERVAL_MS} per device: an activity timestamp is
   *  never worth delaying or failing the request it belongs to. */
  touch(token: string | undefined | null): void;
  /** Observe invalidation of a device, including password resets and logout. */
  onRevoke(listener: (id: string) => void): () => void;
  revoke(id: string): Promise<boolean>;
  /** Drop a single hash from the in-memory set (after the row is deleted). */
  forget(tokenHash: string): void;
  /** Clear the whole in-memory set (after deleteAllAuthTokens). */
  clear(): void;
}

/** Build the registry, seeding the in-memory hash-to-device map from the durable store.
 *  `enabled` reflects whether a master password already exists at startup — auth
 *  is master-password only (onboarding via the app); there is no headless/env-key
 *  bypass. */
export async function createAuthTokenRegistry(
  store: AuthTokenStore,
  opts: { enabled: boolean },
): Promise<AuthTokenRegistry> {
  const records = await store.listAuthTokens();
  const tokenIdsByHash = new Map(records.map((record) => [record.tokenHash, record.id]));
  const tokenUsersByHash = new Map(records.map((record) => [record.tokenHash, record.userId]));
  // Device id → when its `last_seen_at` was last written, so `touch` can skip
  // the write for the rest of the interval. In memory only: after a restart the
  // first request from each device pays one update, which is the point.
  const expiryByHash = new Map(
    records.map((record) => [record.tokenHash, record.expiresAt ?? null]),
  );
  // Hash → when a pairing that has not made its first request lapses.
  const pendingByHash = new Map(
    records.flatMap((record) =>
      record.pendingUntil == null ? [] : [[record.tokenHash, record.pendingUntil] as const],
    ),
  );
  const confirming = new Set<string>();
  const touchedAt = new Map<string, number>();
  const revokeListeners = new Set<(id: string) => void>();
  const notifyRevoked = (id: string): void => {
    for (const listener of revokeListeners) listener(id);
  };
  /** Forget a credential in memory and close whatever still runs on it. */
  const dropHash = (hash: string): void => {
    const id = tokenIdsByHash.get(hash);
    tokenIdsByHash.delete(hash);
    tokenUsersByHash.delete(hash);
    expiryByHash.delete(hash);
    pendingByHash.delete(hash);
    if (id !== undefined) {
      touchedAt.delete(id);
      notifyRevoked(id);
    }
  };
  const lapsed = (hash: string, now: number): boolean => {
    const expiry = expiryByHash.get(hash);
    const pending = pendingByHash.get(hash);
    return (expiry != null && expiry <= now) || (pending !== undefined && pending <= now);
  };
  // Lapsed pairings are deleted, not just ignored, so the Devices list and the
  // database stop carrying them. Best effort: the in-memory gate already refuses them.
  const purgeLapsedPairings = (): void => {
    void store.deleteLapsedPendingAuthTokens().catch(() => undefined);
  };
  const activeHash = (token: string | undefined | null): string | undefined => {
    if (!token) return undefined;
    const hash = hashAuthToken(token);
    if (lapsed(hash, Date.now())) {
      const pairingLapsed = pendingByHash.has(hash);
      dropHash(hash);
      if (pairingLapsed) purgeLapsedPairings();
      return undefined;
    }
    return tokenIdsByHash.has(hash) ? hash : undefined;
  };
  if (records.some((record) => record.pendingUntil != null && record.pendingUntil <= Date.now()))
    purgeLapsedPairings();
  // Expiry must revoke live sockets even when no HTTP request arrives.
  const expiryTimer = setInterval(() => {
    const now = Date.now();
    let pairingLapsed = false;
    for (const hash of [...tokenIdsByHash.keys()]) {
      if (!lapsed(hash, now)) continue;
      pairingLapsed ||= pendingByHash.has(hash);
      dropHash(hash);
    }
    if (pairingLapsed) purgeLapsedPairings();
  }, 60_000);
  expiryTimer.unref();
  // The first authenticated request of a new pairing is what makes it real. Only
  // then are the older entries of the same installation deleted (in the store, in
  // one transaction) and their sessions closed, so an abandoned re-pair never
  // costs the device its working access. Unthrottled, but one write at a time
  // per device; a failed write is retried by the next request.
  const confirm = (hash: string, id: string): void => {
    if (confirming.has(id)) return;
    confirming.add(id);
    void store
      .confirmAuthToken(id)
      .then((result) => {
        if (result.confirmed || result.reason === 'already-confirmed') {
          pendingByHash.delete(hash);
          // Revoked meanwhile: nothing left to stamp.
          if (tokenIdsByHash.get(hash) === id) touchedAt.set(id, Date.now());
        } else if (tokenIdsByHash.get(hash) === id) {
          dropHash(hash);
          if (result.reason === 'expired') purgeLapsedPairings();
        }
        if (!result.confirmed) return;
        for (const replacedId of result.replacedIds) {
          for (const [candidate, candidateId] of tokenIdsByHash) {
            if (candidateId === replacedId) dropHash(candidate);
          }
        }
      })
      .catch(() => undefined)
      .finally(() => confirming.delete(id));
  };
  let enabled = opts.enabled;
  return {
    isEnabled: (): boolean => enabled,
    dispose: (): void => {
      clearInterval(expiryTimer);
    },
    enable: (): void => {
      enabled = true;
    },
    verify(token): boolean {
      if (token === undefined || token === null || token.length === 0) return false;
      return activeHash(token) !== undefined;
    },
    resolveId(token): string | undefined {
      if (token === undefined || token === null || token.length === 0) return undefined;
      const hash = activeHash(token);
      return hash === undefined ? undefined : tokenIdsByHash.get(hash);
    },
    resolveUserId(token): string | undefined {
      if (token === undefined || token === null || token.length === 0) return undefined;
      const hash = activeHash(token);
      return hash === undefined ? undefined : tokenUsersByHash.get(hash);
    },
    isBrowserToken(token): boolean {
      const hash = activeHash(token);
      return hash !== undefined && expiryByHash.get(hash) != null;
    },
    isKnownId(id): boolean {
      return [...tokenIdsByHash.values()].includes(id);
    },
    async mint(label, browser = false): Promise<MintedAuthToken> {
      const token = randomBytes(TOKEN_BYTES).toString('base64url');
      const id = randomBytes(ID_BYTES).toString('base64url');
      const tokenHash = hashAuthToken(token);
      const expiresAt = browser ? Date.now() + BROWSER_SESSION_IDLE_MS : null;
      const userId = await store.insertAuthToken({
        id,
        tokenHash,
        label: label ?? null,
        expiresAt,
      });
      expiryByHash.set(tokenHash, expiresAt);
      tokenIdsByHash.set(tokenHash, id);
      tokenUsersByHash.set(tokenHash, userId);
      return { token, id };
    },
    async mintFor(userId, label): Promise<MintedAuthToken> {
      const token = randomBytes(TOKEN_BYTES).toString('base64url');
      const id = randomBytes(ID_BYTES).toString('base64url');
      const tokenHash = hashAuthToken(token);
      const boundUserId = await store.insertAuthToken({
        id,
        tokenHash,
        label,
        expiresAt: null,
        userId,
      });
      expiryByHash.set(tokenHash, null);
      tokenIdsByHash.set(tokenHash, id);
      tokenUsersByHash.set(tokenHash, boundUserId);
      return { token, id };
    },
    async adoptPersisted(token, id, userId): Promise<void> {
      const tokenHash = hashAuthToken(token);
      const record = (await store.listAuthTokens()).find(
        (entry) => entry.id === id && entry.tokenHash === tokenHash && entry.userId === userId,
      );
      if (!record) throw new Error('persisted auth token unavailable');
      expiryByHash.set(tokenHash, record.expiresAt ?? null);
      if (record.pendingUntil != null) pendingByHash.set(tokenHash, record.pendingUntil);
      tokenIdsByHash.set(tokenHash, id);
      tokenUsersByHash.set(tokenHash, userId);
    },
    async register(
      token,
      id,
      label,
      browser = false,
      installationKey = null,
    ): Promise<MintedAuthToken> {
      const tokenHash = hashAuthToken(token);
      const existingId = tokenIdsByHash.get(tokenHash);
      if (existingId !== undefined) {
        if (existingId !== id) throw new Error('auth token identity collision');
        return { token, id };
      }
      if ([...tokenIdsByHash.values()].includes(id)) throw new Error('auth token id collision');
      const expiresAt = browser ? Date.now() + BROWSER_SESSION_IDLE_MS : null;
      const pendingUntil = Date.now() + PENDING_PAIRING_MS;
      const userId = await store.insertAuthToken({
        id,
        tokenHash,
        label: label ?? null,
        expiresAt,
        installationKey,
        pendingUntil,
      });
      expiryByHash.set(tokenHash, expiresAt);
      pendingByHash.set(tokenHash, pendingUntil);
      tokenIdsByHash.set(tokenHash, id);
      tokenUsersByHash.set(tokenHash, userId);
      return { token, id };
    },
    async bindInstallationKey(id, installationKey): Promise<boolean> {
      const { bound, replacedIds } = await store.setAuthTokenInstallationKey(id, installationKey);
      for (const replacedId of replacedIds) {
        for (const [hash, candidateId] of tokenIdsByHash) {
          if (candidateId === replacedId) dropHash(hash);
        }
      }
      return bound;
    },
    async list(): Promise<PairedDevice[]> {
      const now = Date.now();
      // An expired browser session can no longer sign in and is never revived,
      // so it is no paired device; listing it showed dead "Web browser" rows that
      // read as duplicates. Its row stays until revoked; nothing is deleted here.
      // Devices without an expiry are listed however long they have been unused.
      return (await store.listAuthTokens())
        .filter((record) => record.expiresAt == null || record.expiresAt > now)
        .filter((record) => record.pendingUntil == null || record.pendingUntil > now)
        .map((record) => ({
          id: record.id,
          label: record.label ?? null,
          createdAt: record.createdAt ?? 0,
          lastSeenAt: record.lastSeenAt ?? null,
          pendingUntil: record.pendingUntil ?? null,
        }));
    },
    async rename(id, label): Promise<boolean> {
      return await store.renameAuthToken(id, label);
    },
    touch(token): void {
      if (token === undefined || token === null || token.length === 0) return;
      const hash = activeHash(token);
      const id = hash === undefined ? undefined : tokenIdsByHash.get(hash);
      if (hash === undefined || id === undefined) return;
      if (pendingByHash.has(hash)) {
        confirm(hash, id);
        return;
      }
      const now = Date.now();
      if (now - (touchedAt.get(id) ?? 0) < TOUCH_INTERVAL_MS) return;
      // Claim the interval BEFORE awaiting, so the requests arriving while this
      // write is in flight do not each start one of their own.
      touchedAt.set(id, now);
      const expiresAt =
        hash !== undefined && expiryByHash.get(hash) != null
          ? now + BROWSER_SESSION_IDLE_MS
          : undefined;
      if (hash !== undefined && expiresAt !== undefined) expiryByHash.set(hash, expiresAt);
      void store.touchAuthToken(id, expiresAt).catch(() => {
        // The stamp is diagnostic, not load-bearing. Re-open the interval so the
        // next request retries rather than waiting out a write that never landed.
        touchedAt.delete(id);
      });
    },
    onRevoke(listener): () => void {
      revokeListeners.add(listener);
      return () => {
        revokeListeners.delete(listener);
      };
    },
    async revoke(id): Promise<boolean> {
      const record = (await store.listAuthTokens()).find((candidate) => candidate.id === id);
      if (record === undefined || !(await store.deleteAuthToken(id))) return false;
      tokenIdsByHash.delete(record.tokenHash);
      tokenUsersByHash.delete(record.tokenHash);
      expiryByHash.delete(record.tokenHash);
      pendingByHash.delete(record.tokenHash);
      touchedAt.delete(id);
      notifyRevoked(id);
      return true;
    },
    forget(tokenHash): void {
      dropHash(tokenHash);
    },
    clear(): void {
      const ids = new Set(tokenIdsByHash.values());
      tokenIdsByHash.clear();
      tokenUsersByHash.clear();
      expiryByHash.clear();
      pendingByHash.clear();
      touchedAt.clear();
      for (const id of ids) notifyRevoked(id);
    },
  };
}

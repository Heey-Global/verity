import { randomBytes } from 'node:crypto';

import {
  SECRET_PLACEHOLDER_PREFIX,
  destinationsCover,
  type SecretPlaceholderIssue,
  type SecretPlaceholderIssued,
  type SecretPlaceholderRenew,
} from '@verity/secret-contracts';

import { normalizeFingerprint } from './claude-egress-mtls.js';

/**
 * The Safe's live placeholders (ADR 0036). Each one stands in for a secret value in a
 * sandbox process and is exchanged for the value only for its project's egress peer, on
 * the way to one of its destinations, before its expiry.
 *
 * Everything lives in memory: a restarted Safe knows no placeholder, so running work
 * fails closed and is started again. Values are wiped when a placeholder ends, whether
 * it is revoked, expires or the registry closes.
 */

/** Most placeholders one Safe holds; issuing beyond it is refused, never evicting a live one. */
const DEFAULT_MAX_ENTRIES = 1024;

interface PlaceholderSecretIdentity {
  id: string;
  projectId: string;
}

interface PlaceholderEntry {
  readonly secret: PlaceholderSecretIdentity | undefined;
  readonly checkProtectionState: (() => Promise<void>) | undefined;
  readonly projectId: string;
  readonly peerFingerprint: string;
  destinations: readonly string[];
  expiresAtMs: number;
  readonly approvalExpiresAtMs: number;
  readonly value: Buffer;
}

export class SecretPlaceholderRegistryFullError extends Error {
  constructor() {
    super('The Safe holds the most placeholders it allows');
    this.name = 'SecretPlaceholderRegistryFullError';
  }
}

class SecretPlaceholderRegistryClosedError extends Error {
  constructor() {
    super('The placeholder gateway stopped');
    this.name = 'SecretPlaceholderRegistryClosedError';
  }
}

export interface SecretPlaceholderRegistryOptions {
  now?: () => number;
  maxEntries?: number;
}

export class SecretPlaceholderRegistry {
  private readonly entries = new Map<string, PlaceholderEntry>();
  private closed = false;
  private protectionEpoch = 0;
  private stopEpoch = 0;
  private readonly projectStopEpochs = new Map<string, number>();
  private reservedEntries = 0;
  private readonly now: () => number;
  private readonly maxEntries: number;

  constructor(options: SecretPlaceholderRegistryOptions = {}) {
    this.now = options.now ?? Date.now;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  }

  get size(): number {
    this.sweep();
    return this.entries.size;
  }

  /** Reserves room while the Safe durably commits a multi-secret approval. */
  reserve(count: number): () => void {
    this.sweep();
    if (this.closed) throw new SecretPlaceholderRegistryClosedError();
    if (this.entries.size + this.reservedEntries + count > this.maxEntries) {
      throw new SecretPlaceholderRegistryFullError();
    }
    this.reservedEntries += count;
    let reserved = count;
    return () => {
      this.reservedEntries -= reserved;
      reserved = 0;
    };
  }

  get protectionRevision(): number {
    return this.protectionEpoch;
  }

  get stopRevision(): number {
    return this.stopEpoch;
  }

  /** Ends credentials issued to or owned by the stopped projects. */
  revokeProjects(projects: ReadonlySet<string>): void {
    this.stopEpoch += 1;
    for (const project of projects) this.projectStopEpochs.set(project, this.stopEpoch);
    for (const [placeholder, entry] of this.entries) {
      if (
        projects.has(entry.projectId) ||
        (entry.secret !== undefined && projects.has(entry.secret.projectId))
      ) {
        this.revoke(placeholder);
      }
    }
  }

  /** Ends live credentials for this secret when its protection or value changes. */
  revokeSecret(secret: PlaceholderSecretIdentity): void {
    this.protectionEpoch += 1;
    for (const [placeholder, entry] of this.entries) {
      if (entry.secret?.id === secret.id && entry.secret.projectId === secret.projectId) {
        this.revoke(placeholder);
      }
    }
  }

  /**
   * Binds a fresh placeholder to `request` and `value`. The registry copies the value
   * into memory of its own, so the caller wipes its buffer as usual.
   */
  issue(
    request: SecretPlaceholderIssue,
    value: Uint8Array,
    policy?: {
      secret?: PlaceholderSecretIdentity | undefined;
      approvalExpiresAtMs?: number;
      protectionRevision: number;
      stopRevision?: number | undefined;
      checkProtectionState?: (() => Promise<void>) | undefined;
    },
  ): SecretPlaceholderIssued {
    this.sweep();
    // A value resolved while the gateway stopped must not outlive it.
    if (this.closed) throw new SecretPlaceholderRegistryClosedError();
    if (policy?.secret !== undefined && this.protectionRevision !== policy.protectionRevision) {
      throw new RangeError('Secret protection changed during placeholder issuance');
    }
    if (
      policy?.stopRevision !== undefined &&
      ((this.projectStopEpochs.get(request.projectId) ?? 0) > policy.stopRevision ||
        (policy.secret !== undefined &&
          (this.projectStopEpochs.get(policy.secret.projectId) ?? 0) > policy.stopRevision))
    ) {
      throw new RangeError('A project stopped during placeholder issuance');
    }
    const approvalExpiresAtMs = policy?.approvalExpiresAtMs ?? Infinity;
    if (value.length === 0) throw new RangeError('A placeholder needs a value');
    if (this.entries.size + this.reservedEntries >= this.maxEntries)
      throw new SecretPlaceholderRegistryFullError();
    const placeholder = `${SECRET_PLACEHOLDER_PREFIX}${randomBytes(32).toString('base64url')}`;
    // `Buffer.alloc`, not `Buffer.from`: a small copy could land in Node's shared pool,
    // where the wipe would not reach it.
    const copy = Buffer.alloc(value.length);
    copy.set(value);
    const at = this.now();
    const expiresAtMs = Math.min(at + request.ttlSeconds * 1000, approvalExpiresAtMs);
    if (expiresAtMs <= at) {
      copy.fill(0);
      throw new RangeError('The placeholder approval expired');
    }
    this.entries.set(placeholder, {
      secret:
        policy?.secret === undefined
          ? undefined
          : { id: policy.secret.id, projectId: policy.secret.projectId },
      checkProtectionState: policy?.checkProtectionState,
      projectId: request.projectId,
      peerFingerprint: normalizeFingerprint(request.peerFingerprint),
      destinations: [...request.destinations],
      expiresAtMs,
      approvalExpiresAtMs,
      value: copy,
    });
    return { placeholder, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  /**
   * Extends a live placeholder and narrows it to the destinations it still has; it is
   * never widened. Answers `undefined` for an unknown, expired or revoked placeholder,
   * and revokes one none of whose destinations remain.
   */
  renew(request: SecretPlaceholderRenew): SecretPlaceholderIssued | undefined {
    this.sweep();
    const entry = this.entries.get(request.placeholder);
    if (entry === undefined) return undefined;
    const kept = entry.destinations.filter((destination) =>
      request.destinations.includes(destination),
    );
    if (kept.length === 0) {
      this.revoke(request.placeholder);
      return undefined;
    }
    entry.destinations = kept;
    entry.expiresAtMs = Math.min(this.now() + request.ttlSeconds * 1000, entry.approvalExpiresAtMs);
    return {
      placeholder: request.placeholder,
      expiresAt: new Date(entry.expiresAtMs).toISOString(),
    };
  }

  /** Ends a placeholder at once; an unknown one is ignored, so a retry is safe. */
  revoke(placeholder: string): void {
    const entry = this.entries.get(placeholder);
    if (entry === undefined) return;
    this.entries.delete(placeholder);
    entry.value.fill(0);
  }

  /** All tokens substituted into the request must still be live when it leaves the Safe. */
  allLive(used: ReadonlySet<string>, peerFingerprint: string, host: string): boolean {
    const now = this.now();
    const peer = canonicalPeer(peerFingerprint);
    for (const placeholder of used) {
      const entry = this.entries.get(placeholder);
      if (
        entry === undefined ||
        entry.expiresAtMs <= now ||
        entry.peerFingerprint !== peer ||
        !destinationsCover(entry.destinations, host)
      )
        return false;
    }
    return true;
  }

  /** Before rewriting a covered request, check that its Safe protection state still loads. */
  validateProtection(
    peerFingerprint: string,
    host: string,
    used?: ReadonlySet<string>,
  ): Promise<void> | undefined {
    this.sweep();
    const peer = canonicalPeer(peerFingerprint);
    for (const [placeholder, entry] of this.entries) {
      if (
        entry.checkProtectionState !== undefined &&
        (used === undefined || used.has(placeholder)) &&
        entry.peerFingerprint === peer &&
        destinationsCover(entry.destinations, host)
      ) {
        return entry.checkProtectionState();
      }
    }
  }

  /** Whether `peerFingerprint` holds a live placeholder with a destination covering `host`.
   *  The gateway admits a `CONNECT` only then. */
  coversHost(peerFingerprint: string, host: string): boolean {
    this.sweep();
    const peer = canonicalPeer(peerFingerprint);
    if (peer === undefined) return false;
    for (const entry of this.entries.values()) {
      if (entry.peerFingerprint === peer && destinationsCover(entry.destinations, host)) {
        return true;
      }
    }
    return false;
  }

  /**
   * The value behind `placeholder` for a request from `peerFingerprint` to `host`, or
   * `undefined` when any part of the binding does not match. The answer is the
   * registry's own buffer: read it, do not keep or wipe it.
   */
  exchange(peerFingerprint: string, host: string, placeholder: string): Buffer | undefined {
    this.sweep();
    const entry = this.entries.get(placeholder);
    if (entry === undefined) return undefined;
    if (entry.peerFingerprint !== canonicalPeer(peerFingerprint)) return undefined;
    if (!destinationsCover(entry.destinations, host)) return undefined;
    return entry.value;
  }

  /** Every live value with the placeholder standing in for it, for response redaction. */
  valuesFor(peerFingerprint: string): readonly { placeholder: string; value: Buffer }[] {
    this.sweep();
    const peer = canonicalPeer(peerFingerprint);
    const values: { placeholder: string; value: Buffer }[] = [];
    for (const [placeholder, entry] of this.entries) {
      if (entry.peerFingerprint === peer) values.push({ placeholder, value: entry.value });
    }
    return values;
  }

  /** Revokes every placeholder whose peer no longer belongs to its project, as after a
   *  sandbox certificate was rotated or its project removed. */
  retainPeers(projectOfPeer: (fingerprint: string) => string | undefined): void {
    for (const [placeholder, entry] of this.entries) {
      if (projectOfPeer(entry.peerFingerprint) !== entry.projectId) this.revoke(placeholder);
    }
  }

  /** Drops expired placeholders and wipes their values. */
  sweep(): void {
    const now = this.now();
    for (const [placeholder, entry] of this.entries) {
      if (entry.expiresAtMs <= now) this.revoke(placeholder);
    }
  }

  /** Revokes every placeholder and refuses new ones, as a Safe restart would. */
  close(): void {
    this.closed = true;
    for (const placeholder of [...this.entries.keys()]) this.revoke(placeholder);
  }
}

function canonicalPeer(fingerprint: string): string | undefined {
  try {
    return normalizeFingerprint(fingerprint);
  } catch {
    return undefined;
  }
}

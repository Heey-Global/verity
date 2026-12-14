import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';

import { normalizeDestinationHost } from '@verity/secret-contracts';

import { issueHostCertificate, signatureAlgorithm } from './secret-placeholder-x509.js';

/**
 * Server certificates for the hosts the placeholder gateway terminates TLS for (ADR
 * 0036). Each is issued on first use by the project egress CA the sandbox trusts, for
 * exactly one host, and kept for half a day. A wildcard destination matches hosts at any
 * depth, which a wildcard certificate cannot, so certificates are per host rather than
 * per destination. Issuance stays in process: the CA key is never written to disk.
 */

/** The CA that signs gateway leaves; delivered over the private control socket. */
export interface PlaceholderCa {
  readonly cert: string;
  readonly key: string;
}

interface PlaceholderLeaf {
  readonly cert: string;
  readonly key: string;
}

const LEAF_VALIDITY_MS = 24 * 60 * 60 * 1000;
/** Renew a cached leaf well before it lapses, so a long connection never sees it expire. */
const LEAF_REUSE_MS = 12 * 60 * 60 * 1000;
const MAX_CACHED_LEAVES = 256;
/** A leaf with less time than this left is not served, from the cache or new. */
const LEAF_MIN_REMAINING_MS = 60 * 60 * 1000;

export type PlaceholderLeafIssuer = (host: string) => Promise<PlaceholderLeaf>;

/**
 * Fails at configuration, not on a sandbox's first connection, when the material could
 * never sign a leaf: no CA certificate, an encrypted key, or a key of another certificate.
 * Otherwise `status` would promise placeholders that no tunnel could carry.
 */
function loadCa(ca: PlaceholderCa): Parameters<typeof issueHostCertificate>[0] {
  const certificate = new X509Certificate(ca.cert);
  if (!certificate.ca) throw new Error('Placeholder CA is not a CA certificate');
  const key = createPrivateKey(ca.key);
  signatureAlgorithm(key);
  const spki = (value: ReturnType<typeof createPublicKey>): Buffer =>
    value.export({ type: 'spki', format: 'der' });
  if (!spki(createPublicKey(key)).equals(spki(certificate.publicKey))) {
    throw new Error('Placeholder CA key does not belong to its certificate');
  }
  return { certificate, key };
}

/** A caching issuer bound to one CA. */
export function createPlaceholderLeafIssuer(
  ca: PlaceholderCa,
  options: { now?: () => number } = {},
): PlaceholderLeafIssuer {
  const now = options.now ?? Date.now;
  const authority = loadCa(ca);
  const cache = new Map<string, { leaf: PlaceholderLeaf; issuedAt: number; validTo: number }>();
  return (requested) => {
    // Only a normalized host name ever reaches the certificate.
    const host = normalizeDestinationHost(requested);
    if (host === undefined) return Promise.reject(new Error('Not a host name'));
    const cached = cache.get(host);
    if (
      cached !== undefined &&
      now() - cached.issuedAt < LEAF_REUSE_MS &&
      // A leaf clamped to a CA that expires soon ends before the reuse window does.
      cached.validTo - now() > LEAF_MIN_REMAINING_MS
    ) {
      return Promise.resolve(cached.leaf);
    }
    cache.delete(host);
    if (cache.size >= MAX_CACHED_LEAVES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    try {
      const leaf = issueHostCertificate(authority, host, {
        now: new Date(now()),
        validityMs: LEAF_VALIDITY_MS,
      });
      cache.set(host, {
        leaf,
        issuedAt: now(),
        validTo: Date.parse(new X509Certificate(leaf.cert).validTo),
      });
      return Promise.resolve(leaf);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('Leaf issuance failed'));
    }
  };
}

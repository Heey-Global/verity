import { execFile } from 'node:child_process';
import { X509Certificate, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { normalizeDestinationHost } from '@verity/secret-contracts';

const execFileAsync = promisify(execFile);

/**
 * Server certificates for the hosts the placeholder gateway terminates TLS for (ADR
 * 0036). Each is issued on first use by the project egress CA the sandbox trusts, for
 * exactly one host, and kept for a day. A wildcard destination matches hosts at any
 * depth, which a wildcard certificate cannot, so certificates are per host rather than
 * per destination.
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

const LEAF_VALIDITY_DAYS = 1;
/** Renew a cached leaf well before it lapses, so a long connection never sees it expire. */
const LEAF_REUSE_MS = 12 * 60 * 60 * 1000;
const MAX_CACHED_LEAVES = 256;
const OPENSSL_TIMEOUT_MS = 20_000;
/** Most issuances at once: a wildcard lets a sandbox name many hosts, and each costs
 *  two openssl processes in the process that also serves model-account egress. */
const MAX_CONCURRENT_ISSUANCES = 4;

export type PlaceholderLeafIssuer = (host: string) => Promise<PlaceholderLeaf>;

/** Issues one leaf for `host` with openssl, which the gateway image carries. */
async function issueLeaf(ca: PlaceholderCa, host: string): Promise<PlaceholderLeaf> {
  const dir = await mkdtemp(join(tmpdir(), 'verity-ph-leaf-'));
  const run = (args: readonly string[]): Promise<unknown> =>
    execFileAsync('openssl', [...args], { cwd: dir, timeout: OPENSSL_TIMEOUT_MS });
  try {
    await Promise.all([
      writeFile(join(dir, 'ca.crt'), ca.cert),
      writeFile(join(dir, 'ca.key'), ca.key, { mode: 0o600 }),
      writeFile(
        join(dir, 'leaf.ext'),
        [
          'basicConstraints=critical,CA:FALSE',
          'keyUsage=critical,digitalSignature,keyEncipherment',
          'extendedKeyUsage=serverAuth',
          `subjectAltName=DNS:${host}`,
          '',
        ].join('\n'),
      ),
    ]);
    await run([
      'req',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-subj',
      `/CN=${host}`,
      '-keyout',
      'leaf.key',
      '-out',
      'leaf.csr',
    ]);
    await run([
      'x509',
      '-req',
      '-days',
      String(LEAF_VALIDITY_DAYS),
      '-in',
      'leaf.csr',
      '-CA',
      'ca.crt',
      '-CAkey',
      'ca.key',
      '-set_serial',
      `0x${randomBytes(16).toString('hex')}`,
      '-extfile',
      'leaf.ext',
      '-out',
      'leaf.crt',
    ]);
    const [key, cert] = await Promise.all([
      readFile(join(dir, 'leaf.key'), 'utf8'),
      readFile(join(dir, 'leaf.crt'), 'utf8'),
    ]);
    return { cert, key };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Fails at configuration, not on a sandbox's first connection, when the material could
 * never sign a leaf: no CA certificate, an encrypted key, or a key of another certificate.
 * Otherwise `status` would promise placeholders that no tunnel could carry.
 */
function assertUsableCa(ca: PlaceholderCa): void {
  const certificate = new X509Certificate(ca.cert);
  if (!certificate.ca) throw new Error('Placeholder CA is not a CA certificate');
  const spki = (key: ReturnType<typeof createPublicKey>): Buffer =>
    key.export({ type: 'spki', format: 'der' });
  if (!spki(createPublicKey(createPrivateKey(ca.key))).equals(spki(certificate.publicKey))) {
    throw new Error('Placeholder CA key does not belong to its certificate');
  }
}

/**
 * A caching issuer bound to one CA. Concurrent requests for a host share one issuance;
 * a failed one is not cached, so the next connection tries again.
 */
export function createPlaceholderLeafIssuer(
  ca: PlaceholderCa,
  options: { now?: () => number; issue?: typeof issueLeaf } = {},
): PlaceholderLeafIssuer {
  const now = options.now ?? Date.now;
  const issueOne = options.issue ?? issueLeaf;
  let running = 0;
  const waiting: (() => void)[] = [];
  const issue = async (authority: PlaceholderCa, host: string): Promise<PlaceholderLeaf> => {
    // A finishing issuance hands its slot straight to the next waiter, so a newcomer
    // cannot take it in between.
    if (running >= MAX_CONCURRENT_ISSUANCES) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      running += 1;
    }
    try {
      return await issueOne(authority, host);
    } finally {
      const next = waiting.shift();
      if (next === undefined) running -= 1;
      else next();
    }
  };
  assertUsableCa(ca);
  const cache = new Map<string, { leaf: Promise<PlaceholderLeaf>; issuedAt: number }>();
  return (requested) => {
    // Only a normalized host name ever reaches the subject line or the SAN.
    const host = normalizeDestinationHost(requested);
    if (host === undefined) return Promise.reject(new Error('Not a host name'));
    const cached = cache.get(host);
    if (cached !== undefined && now() - cached.issuedAt < LEAF_REUSE_MS) return cached.leaf;
    if (cache.size >= MAX_CACHED_LEAVES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    const leaf = issue(ca, host);
    cache.delete(host);
    cache.set(host, { leaf, issuedAt: now() });
    leaf.catch(() => {
      if (cache.get(host)?.leaf === leaf) cache.delete(host);
    });
    return leaf;
  };
}

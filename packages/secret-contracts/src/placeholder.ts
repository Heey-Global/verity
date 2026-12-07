import { z } from 'zod';
import { isoUtcTimestampSchema, secretContractIdSchema, sha256HexSchema } from './common.js';

/**
 * Destination-bound secret placeholders (ADR 0036). A secret's destinations name the
 * HTTPS hosts it may reach; a placeholder stands in for its value in a sandbox process
 * and is exchanged for the value only on the way to one of those hosts.
 */

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
/** The last label starts with a letter, as every top-level domain does. That also refuses
 *  `10.0.0.1`, `127.1` and `0x7f.1`, which URL parsers read as IPv4 addresses. */
const HOST = new RegExp(`^(?:${LABEL}\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`);

function isDestination(value: string): boolean {
  if (value.length > 253) return false;
  return HOST.test(value.startsWith('*.') ? value.slice(2) : value);
}

/** The most destinations one secret has. */
export const SECRET_DESTINATIONS_MAX = 16;

/**
 * One destination: a lowercase host name of at least two labels, or `*.` followed by
 * one of at least two labels. Port 443 is implied; IP addresses, ports and paths are
 * not destinations. `*.com` is refused so a wildcard never spans a whole top-level
 * domain. There is no public-suffix check: `*.co.uk` and `*.github.io`, where anyone
 * can register a host, are accepted, and the person confirming them decides (ADR 0036).
 * Callers lowercase and trim typed input before parsing.
 */
export const secretDestinationSchema = z
  .string()
  .max(253)
  .refine(
    isDestination,
    'destination must be a lowercase host name, optionally starting with "*."',
  );
export type SecretDestination = z.infer<typeof secretDestinationSchema>;

/** A secret's destinations: unique, at most {@link SECRET_DESTINATIONS_MAX}. */
export const secretDestinationsSchema = z
  .array(secretDestinationSchema)
  .min(1)
  .max(SECRET_DESTINATIONS_MAX)
  .refine((list) => new Set(list).size === list.length, 'destinations must be unique');

/** A host as a request names it, normalized for comparison, or `undefined` when it
 *  could never match a destination. */
export function normalizeDestinationHost(host: string): string | undefined {
  // ASCII only, before lowercasing: `toLowerCase` folds some non-ASCII letters, such as
  // the Kelvin sign, into ASCII ones, which would let a different name match.
  if (host.length > 254 || !/^[\x21-\x7e]+$/u.test(host)) return undefined;
  const lower = host.toLowerCase().replace(/\.$/u, '');
  return lower.length <= 253 && HOST.test(lower) ? lower : undefined;
}

/**
 * Whether `host` is covered by `destination`. An exact destination matches only itself;
 * `*.example.com` matches every host below `example.com`, at any depth, but not
 * `example.com` itself.
 */
export function destinationMatches(destination: string, host: string): boolean {
  // Fails closed on a destination that never passed the schema, such as `*.com`.
  if (!isDestination(destination)) return false;
  const normalized = normalizeDestinationHost(host);
  if (normalized === undefined) return false;
  if (!destination.startsWith('*.')) return normalized === destination;
  return normalized.endsWith(destination.slice(1));
}

/** Whether any of a secret's destinations covers `host`. */
export function destinationsCover(destinations: readonly string[], host: string): boolean {
  return destinations.some((destination) => destinationMatches(destination, host));
}

/** Every placeholder starts with this, so the Safe finds one without provider formats. */
export const SECRET_PLACEHOLDER_PREFIX = 'verity-ph-' as const;
/** 256 random bits as unpadded base64url. */
export const secretPlaceholderSchema = z
  .string()
  .regex(new RegExp(`^${SECRET_PLACEHOLDER_PREFIX}[A-Za-z0-9_-]{43}$`));

const PLACEHOLDER_IN_TEXT = `(?<![A-Za-z0-9_-])${SECRET_PLACEHOLDER_PREFIX}[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])`;

/** Placeholder-shaped text in `text`, in order; the Safe still checks each one's binding.
 *  A fresh expression per call, so no shared `lastIndex` skips a match. */
export function findSecretPlaceholders(text: string): string[] {
  return text.match(new RegExp(PLACEHOLDER_IN_TEXT, 'g')) ?? [];
}

/**
 * Whether `text` mentions the placeholder prefix at all. The Safe refuses a request where
 * it does but {@link findSecretPlaceholders} finds no usable placeholder there, such as
 * one glued to other token characters, rather than forward the placeholder upstream.
 */
export function mentionsSecretPlaceholder(text: string): boolean {
  return text.toLowerCase().includes(SECRET_PLACEHOLDER_PREFIX);
}

/** No placeholder lives longer than this without a renewal. */
export const SECRET_PLACEHOLDER_MAX_TTL_SECONDS = 15 * 60;
/** How often the Server renews a placeholder while its command or dev server runs. */
export const SECRET_PLACEHOLDER_RENEW_INTERVAL_SECONDS = 5 * 60;

const ttlSecondsSchema = z.number().int().min(1).max(SECRET_PLACEHOLDER_MAX_TTL_SECONDS);

/**
 * What the Server asks the Safe to bind a new placeholder to. The Server sends the secret
 * source in the same frame, under the Safe's own source schema, as for `release`.
 */
export const secretPlaceholderIssueSchema = z
  .object({
    purpose: z.enum(['cli', 'dev-server']),
    projectId: secretContractIdSchema,
    /** SHA-256 of the project's egress client certificate: the only peer that may
     *  exchange the placeholder. */
    peerFingerprint: sha256HexSchema,
    destinations: secretDestinationsSchema,
    ttlSeconds: ttlSecondsSchema,
  })
  .strict();
export type SecretPlaceholderIssue = z.infer<typeof secretPlaceholderIssueSchema>;

/** The answer to an issue or a renewal. */
export const secretPlaceholderIssuedSchema = z
  .object({ placeholder: secretPlaceholderSchema, expiresAt: isoUtcTimestampSchema })
  .strict();
export type SecretPlaceholderIssued = z.infer<typeof secretPlaceholderIssuedSchema>;

/**
 * Extends a live placeholder; an expired or revoked one is not revived. It carries the
 * secret's current destinations, and the Safe keeps only those of them the placeholder
 * was issued for: a renewal narrows the binding after a destination was removed and
 * never widens it. When none of them remain, the Safe revokes the placeholder and
 * refuses the renewal. A Server whose secret has no destination left revokes the
 * placeholder instead of renewing it.
 */
export const secretPlaceholderRenewSchema = z
  .object({
    placeholder: secretPlaceholderSchema,
    destinations: secretDestinationsSchema,
    ttlSeconds: ttlSecondsSchema,
  })
  .strict();
export type SecretPlaceholderRenew = z.infer<typeof secretPlaceholderRenewSchema>;

/** Ends a placeholder at once. Revoking an unknown one succeeds, so a retry is safe. */
export const secretPlaceholderRevokeSchema = z
  .object({ placeholder: secretPlaceholderSchema })
  .strict();
export type SecretPlaceholderRevoke = z.infer<typeof secretPlaceholderRevokeSchema>;

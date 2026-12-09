import { findSecretPlaceholders, mentionsSecretPlaceholder } from '@verity/secret-contracts';

/**
 * How the placeholder gateway rewrites one request and its response (ADR 0036). Pure
 * functions, so every rule is tested without a network.
 *
 * A placeholder is exchanged only in header values, inside `Authorization: Basic` after
 * decoding, and in query parameter values. A request that mentions the placeholder
 * prefix anywhere else, or carries a placeholder the caller cannot exchange, is refused
 * as a whole rather than forwarded with the placeholder.
 */

/** The request cannot go upstream; the gateway answers it itself. */
export class PlaceholderRequestRefusedError extends Error {
  constructor(readonly reason: string) {
    super(`placeholder request refused: ${reason}`);
    this.name = 'PlaceholderRequestRefusedError';
  }
}

/** Looks up the value of one placeholder for this request's peer and host. */
export type PlaceholderExchange = (placeholder: string) => Buffer | undefined;

/** Headers that describe one hop and never pass on; `Accept-Encoding` is dropped so a
 *  response stays readable for redaction. */
const DROPPED_HEADERS = new Set([
  'accept-encoding',
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-authenticate',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function replaceIn(text: string, exchange: PlaceholderExchange, where: string): string {
  let replaced = text;
  for (const placeholder of new Set(findSecretPlaceholders(text))) {
    const value = exchange(placeholder);
    if (value === undefined)
      throw new PlaceholderRequestRefusedError(`unusable placeholder in ${where}`);
    // Node reads and writes header bytes as latin1, so this keeps every byte as it is.
    replaced = replaced.split(placeholder).join(value.toString('latin1'));
  }
  // A prefix the scan did not find, such as one glued to other token characters, is
  // refused rather than sent upstream; so is one a value brought in.
  if (mentionsSecretPlaceholder(replaced)) {
    throw new PlaceholderRequestRefusedError(`placeholder prefix in ${where}`);
  }
  return replaced;
}

/** Whether a header value holds only bytes a field value may carry (RFC 9110 §5.5): tab,
 *  visible ASCII, space and obs-text. Any other control byte, such as one a secret value
 *  brought in, is refused here rather than failing later in the HTTP client. */
function headerSafe(value: string): boolean {
  return !/[^\t\x20-\x7e\x80-\xff]/u.test(value);
}

function rewriteHeaderValue(name: string, value: string, exchange: PlaceholderExchange): string {
  if (name === 'cookie') {
    if (mentionsSecretPlaceholder(value)) {
      throw new PlaceholderRequestRefusedError('placeholder prefix in cookie');
    }
    return value;
  }
  if (name === 'authorization') {
    const basic = /^basic[ \t]+([A-Za-z0-9+/]+={0,2})[ \t]*$/iu.exec(value);
    if (basic !== null) {
      const decoded = Buffer.from(basic[1]!, 'base64').toString('latin1');
      if (findSecretPlaceholders(decoded).length > 0 || mentionsSecretPlaceholder(decoded)) {
        const replaced = replaceIn(decoded, exchange, 'basic credentials');
        return `Basic ${Buffer.from(replaced, 'latin1').toString('base64')}`;
      }
    }
  }
  return replaceIn(value, exchange, `header ${name}`);
}

/** Percent-encodes every byte outside the unreserved set, so any value survives as it is. */
function percentEncodeBytes(value: Buffer): string {
  let encoded = '';
  for (const byte of value) {
    const char = String.fromCharCode(byte);
    encoded += /[A-Za-z0-9\-._~]/u.test(char)
      ? char
      : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return encoded;
}

/** Tolerant percent-decoding, so `%76erity-ph-` is seen as the prefix it spells. */
function percentDecoded(text: string): string {
  let decoded = text;
  for (let round = 0; round < 4; round++) {
    // Byte by byte: a run that is not valid UTF-8 must not hide a spelled prefix beside it.
    const next = decoded.replace(/%([0-9a-f]{2})/giu, (_escape, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (next === decoded) break;
    decoded = next;
  }
  return decoded;
}

/**
 * The request target with placeholders in query values exchanged. The path, query
 * names and fragment never carry one.
 */
export function rewriteRequestTarget(target: string, exchange: PlaceholderExchange): string {
  if (!target.startsWith('/')) throw new PlaceholderRequestRefusedError('request target');
  const queryStart = target.indexOf('?');
  const path = queryStart < 0 ? target : target.slice(0, queryStart);
  if (mentionsSecretPlaceholder(percentDecoded(path))) {
    throw new PlaceholderRequestRefusedError('placeholder prefix in path');
  }
  if (queryStart < 0) return target;
  const query = target.slice(queryStart + 1);
  const pairs = query.split('&').map((pair) => {
    const equals = pair.indexOf('=');
    const name = equals < 0 ? pair : pair.slice(0, equals);
    if (mentionsSecretPlaceholder(percentDecoded(name))) {
      throw new PlaceholderRequestRefusedError('placeholder prefix in query name');
    }
    if (equals < 0) return pair;
    const value = pair.slice(equals + 1);
    const found = findSecretPlaceholders(value);
    let rewritten = value;
    for (const placeholder of new Set(found)) {
      const secret = exchange(placeholder);
      if (secret === undefined) {
        throw new PlaceholderRequestRefusedError('unusable placeholder in query');
      }
      rewritten = rewritten.split(placeholder).join(percentEncodeBytes(secret));
    }
    if (mentionsSecretPlaceholder(percentDecoded(rewritten))) {
      throw new PlaceholderRequestRefusedError('placeholder prefix in query');
    }
    return `${name}=${rewritten}`;
  });
  return `${path}?${pairs.join('&')}`;
}

/**
 * The request headers to send upstream, as raw name/value pairs with placeholders
 * exchanged. `Host` is checked by the caller and set by the upstream request.
 */
export function rewriteRequestHeaders(
  rawHeaders: readonly string[],
  exchange: PlaceholderExchange,
): [string, string][] {
  const headers: [string, string][] = [];
  // Headers the client names in `Connection` end at this hop too (RFC 9110 §7.6.1).
  const hopByHop = new Set<string>();
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    if (rawHeaders[index]!.toLowerCase() !== 'connection') continue;
    for (const token of rawHeaders[index + 1]!.split(',')) hopByHop.add(token.trim().toLowerCase());
  }
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    const name = rawHeaders[index]!;
    const lower = name.toLowerCase();
    // A name never carries a placeholder, so a prefix there is refused, even on a header
    // that would be dropped.
    if (mentionsSecretPlaceholder(name)) {
      throw new PlaceholderRequestRefusedError('placeholder prefix in header name');
    }
    if (DROPPED_HEADERS.has(lower) || hopByHop.has(lower) || lower === 'host') continue;
    const value = rewriteHeaderValue(lower, rawHeaders[index + 1]!, exchange);
    if (!headerSafe(value)) throw new PlaceholderRequestRefusedError(`header ${lower}`);
    headers.push([name, value]);
  }
  return headers;
}

/**
 * Watches a request body for the placeholder prefix, across chunk boundaries and in any
 * letter case. The body is never rewritten; a body that mentions the prefix fails the
 * request, so a tool that puts its key into a body learns it needs another way.
 */
export function createBodyPrefixWatch(): (chunk: Buffer) => boolean {
  const prefix = 'verity-ph-';
  let tail = '';
  return (chunk) => {
    const text = tail + chunk.toString('latin1').toLowerCase();
    tail = text.slice(-(prefix.length - 1));
    return text.includes(prefix);
  };
}

/** One searchable form of a live value in a response. */
interface ResponseNeedle {
  readonly needle: string;
  readonly caseInsensitive: boolean;
}

/** The marker a redacted value is replaced with. */
export const PLACEHOLDER_REDACTION_MARKER = '[REDACTED]';

/**
 * The forms of `values` the gateway redacts from responses: plain, JSON-escaped, base64
 * (padded, unpadded and base64url) and percent-encoded. Text is compared as latin1 so a
 * byte sequence and its string form agree; the longest needle is searched first so a
 * shorter value cannot cut through a longer one.
 */
export function responseNeedles(
  values: readonly Buffer[],
  /** Further exact strings to redact, such as rewritten credentials as they were sent. */
  sent: readonly string[] = [],
): ResponseNeedle[] {
  const needles: ResponseNeedle[] = sent
    .filter((needle) => needle.length > 0)
    .map((needle) => ({ needle, caseInsensitive: false }));
  for (const raw of values) {
    if (raw.length === 0) continue;
    const text = raw.toString('utf8');
    const base64 = raw.toString('base64');
    const json = JSON.stringify(text).slice(1, -1);
    // Serializers differ: some escape `/`, some every non-ASCII code unit as `\uXXXX`,
    // in either letter case, which the case-insensitive needle covers.
    const asciiJson = json.replace(
      /[\u007f-\uffff]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
    const latin1 = (form: string): string => Buffer.from(form, 'utf8').toString('latin1');
    const exact = new Set([
      raw.toString('latin1'),
      latin1(json),
      latin1(json.replaceAll('/', '\\/')),
      base64,
      base64.replace(/=+$/u, ''),
      raw.toString('base64url'),
    ]);
    for (const needle of exact)
      if (needle.length > 0) needles.push({ needle, caseInsensitive: false });
    if (asciiJson !== json) {
      for (const needle of new Set([asciiJson, asciiJson.replaceAll('/', '\\/')]))
        needles.push({ needle, caseInsensitive: true });
    }
    // Both the form a client library writes and the one the gateway itself writes into a
    // query, which also encodes `!'()*` and keeps bytes that are not UTF-8.
    for (const encoded of new Set([encodeURIComponent(text), percentEncodeBytes(raw)]))
      if (encoded !== raw.toString('latin1'))
        needles.push({ needle: encoded, caseInsensitive: true });
  }
  return needles.sort((left, right) => right.needle.length - left.needle.length);
}

/**
 * Where needles occur in `text`, longest needle first and never overlapping one already
 * chosen, so a shorter value cannot cut through a longer one and strand its remainder.
 */
function matchIntervals(text: string, needles: readonly ResponseNeedle[]): [number, number][] {
  const chosen: [number, number][] = [];
  const lower = text.toLowerCase();
  for (const { needle, caseInsensitive } of needles) {
    const haystack = caseInsensitive ? lower : text;
    const wanted = caseInsensitive ? needle.toLowerCase() : needle;
    let from = 0;
    for (;;) {
      const start = haystack.indexOf(wanted, from);
      if (start < 0) break;
      const end = start + wanted.length;
      if (chosen.some(([s, e]) => start < e && s < end)) {
        from = start + 1;
        continue;
      }
      chosen.push([start, end]);
      from = end;
    }
  }
  return chosen.sort((left, right) => left[0] - right[0]);
}

/** `text` up to `limit` with every interval inside it replaced by the marker. */
function replaceIntervals(
  text: string,
  intervals: readonly [number, number][],
  limit: number,
): string {
  let out = '';
  let at = 0;
  for (const [start, end] of intervals) {
    if (end > limit) break;
    out += text.slice(at, start) + PLACEHOLDER_REDACTION_MARKER;
    at = end;
  }
  return out + text.slice(at, limit);
}

function redactText(text: string, needles: readonly ResponseNeedle[]): string {
  return replaceIntervals(text, matchIntervals(text, needles), text.length);
}

/** A response header value, as Node decodes it (latin1), with every live value redacted. */
export function redactHeaderValue(value: string, needles: readonly ResponseNeedle[]): string {
  return redactText(value, needles);
}

/**
 * Where the pending tail starts: the earliest position from which the rest of `text`
 * is still the start of some needle, so the next chunk could complete it. Anything
 * before it can go out now, which keeps streaming responses such as server-sent events
 * flowing instead of holding back a needle's length of every event.
 */
function pendingFrom(text: string, needles: readonly ResponseNeedle[]): number {
  let from = text.length;
  const lower = text.toLowerCase();
  for (const { needle, caseInsensitive } of needles) {
    const haystack = caseInsensitive ? lower : text;
    const wanted = caseInsensitive ? needle.toLowerCase() : needle;
    const first = wanted[0];
    for (let start = Math.max(0, text.length - wanted.length + 1); start < from; start++) {
      if (haystack[start] !== first) continue;
      if (wanted.startsWith(haystack.slice(start))) {
        from = start;
        break;
      }
    }
  }
  return from;
}

/**
 * A streaming redactor for a response body. Text stays pending only while it could
 * still become a needle with the next chunk, and while a match reaches into that tail,
 * since a longer needle (a padded base64 form, say) might yet cover it. `end` redacts
 * and flushes the rest.
 */
export function createBodyRedactor(needles: readonly ResponseNeedle[]): {
  push(chunk: Buffer): Buffer;
  end(): Buffer;
} {
  let pending = '';
  return {
    push(chunk) {
      const text = pending + chunk.toString('latin1');
      const intervals = matchIntervals(text, needles);
      let limit = pendingFrom(text, needles);
      for (const [start, end] of intervals) {
        if (start < limit && end > limit) limit = start;
      }
      pending = text.slice(limit);
      return Buffer.from(replaceIntervals(text, intervals, limit), 'latin1');
    },
    end() {
      const rest = Buffer.from(redactText(pending, needles), 'latin1');
      pending = '';
      return rest;
    },
  };
}

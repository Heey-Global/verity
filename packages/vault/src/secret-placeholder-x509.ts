import {
  X509Certificate,
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from 'node:crypto';
import { isIP } from 'node:net';

import { normalizeDestinationHost } from '@verity/secret-contracts';

/**
 * Just enough X.509 to issue the placeholder gateway's host certificates in process
 * (ADR 0036): the CA key signs with `node:crypto` and never touches the disk, and no
 * openssl process is started per host. Only the shapes this issuer writes are encoded.
 */

function length(size: number): Buffer {
  if (size < 0x80) return Buffer.from([size]);
  const bytes: number[] = [];
  for (let rest = size; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}

const sequence = (...items: Buffer[]): Buffer => tlv(0x30, ...items);
const set = (...items: Buffer[]): Buffer => tlv(0x31, ...items);
const octets = (content: Buffer): Buffer => tlv(0x04, content);
const bits = (content: Buffer, unused = 0): Buffer => tlv(0x03, Buffer.from([unused]), content);
const utf8 = (text: string): Buffer => tlv(0x0c, Buffer.from(text, 'utf8'));
const TRUE = tlv(0x01, Buffer.from([0xff]));
const NULL = Buffer.from([0x05, 0x00]);

function positiveInteger(value: Buffer): Buffer {
  return tlv(0x02, value[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), value]) : value);
}

function oid(dotted: string): Buffer {
  const [first, second, ...rest] = dotted.split('.').map(Number);
  const bytes = [first! * 40 + second!];
  for (const arc of rest) {
    const chunk = [arc & 0x7f];
    for (let value = arc >> 7; value > 0; value >>= 7) chunk.unshift(0x80 | (value & 0x7f));
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** UTCTime, as RFC 5280 requires for dates before 2050. */
function time(date: Date): Buffer {
  const iso = date.toISOString();
  // UTCTime holds two-digit years and stops at 2049.
  if (!iso.startsWith('20') || iso >= '2050') throw new Error('Certificate date out of range');
  const text = `${iso.slice(2, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
  return tlv(0x17, Buffer.from(text, 'ascii'));
}

/** The element of `der` that starts at `offset`: where its content starts and ends. */
function element(der: Buffer, offset: number): { tag: number; start: number; end: number } {
  const tag = der[offset]!;
  let size = der[offset + 1]!;
  let start = offset + 2;
  if (size & 0x80) {
    const count = size & 0x7f;
    size = 0;
    for (let index = 0; index < count; index++) size = size * 256 + der[start + index]!;
    start += count;
  }
  return { tag, start, end: start + size };
}

/** The key identifier of a public key: the leftmost 160 bits of the SHA-256 of its key
 *  bits (RFC 7093 §2, method 1). An identifier, not a signature; a CA's own identifier
 *  is reused as it is wherever it has one. */
function keyIdentifier(spkiDer: Buffer): Buffer {
  const spki = element(spkiDer, 0);
  const keyBits = element(spkiDer, element(spkiDer, spki.start).end);
  // Skip the BIT STRING's unused-bits octet.
  return createHash('sha256')
    .update(spkiDer.subarray(keyBits.start + 1, keyBits.end))
    .digest()
    .subarray(0, 20);
}

/**
 * What a leaf needs of its CA, read from the CA certificate exactly as encoded: the
 * subject to name as issuer, and the key identifier for the leaf's Authority Key
 * Identifier. Strict verifiers (OpenSSL's X509_STRICT, Python 3.13's default context)
 * refuse a CA-issued certificate without one, and one that differs from the CA's own
 * Subject Key Identifier, so the CA's is reused when it has one.
 */
function issuerOf(certificate: X509Certificate): { subject: Buffer; keyId: Buffer } {
  const der = certificate.raw;
  const tbs = element(der, element(der, 0).start);
  let at = tbs.start;
  // version [0] (optional), serial, signature, issuer, validity, subject, key, …, [3]
  if (der[at] === 0xa0) at = element(der, at).end;
  for (let field = 0; field < 4; field++) at = element(der, at).end;
  const subjectEnd = element(der, at).end;
  const subject = der.subarray(at, subjectEnd);
  const spkiEnd = element(der, subjectEnd).end;
  let keyId = keyIdentifier(der.subarray(subjectEnd, spkiEnd));
  for (at = spkiEnd; at < tbs.end;) {
    const field = element(der, at);
    if (field.tag === 0xa3) {
      const list = element(der, field.start);
      for (let ext = list.start; ext < list.end;) {
        const item = element(der, ext);
        const id = element(der, item.start);
        if (der.subarray(item.start, id.end).equals(oid('2.5.29.14'))) {
          // extnValue OCTET STRING, after an optional critical BOOLEAN, holds the
          // OCTET STRING of the key identifier.
          let value = element(der, id.end);
          if (value.tag === 0x01) value = element(der, value.end);
          const inner = element(der, value.start);
          keyId = Buffer.from(der.subarray(inner.start, inner.end));
        }
        ext = item.end;
      }
    }
    at = field.end;
  }
  return { subject, keyId };
}

/** The signature algorithm for a CA key; throws for a key type this issuer cannot sign with. */
export function signatureAlgorithm(key: KeyObject): Buffer {
  if (key.asymmetricKeyType === 'rsa') return sequence(oid('1.2.840.113549.1.1.11'), NULL);
  if (key.asymmetricKeyType === 'ec') return sequence(oid('1.2.840.10045.4.3.2'));
  throw new Error('Placeholder CA key must be RSA or EC');
}

/**
 * A server certificate for `host`, valid from five minutes ago for `validityMs`, with a
 * fresh P-256 key, signed by the CA. `host` must already be a normalized host name.
 */
export function issueHostCertificate(
  ca: { certificate: X509Certificate; key: KeyObject },
  host: string,
  options: { now: Date; validityMs: number },
): { cert: string; key: string } {
  // The CA signs nothing but a plain host name: no address, no wildcard, no other bytes.
  if (!/^[a-z0-9.-]+$/u.test(host) || normalizeDestinationHost(host) !== host || isIP(host) !== 0) {
    throw new Error('Not a host name');
  }
  const leaf = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x01;
  const algorithm = signatureAlgorithm(ca.key);
  const issuer = issuerOf(ca.certificate);
  const leafSpki = leaf.publicKey.export({ type: 'spki', format: 'der' });
  const caValidTo = Date.parse(ca.certificate.validTo);
  const notAfter = Math.min(options.now.getTime() + options.validityMs, caValidTo);
  // A CA about to expire would yield a leaf no client accepts; say so instead.
  if (Number.isNaN(caValidTo) || notAfter - options.now.getTime() < 60 * 60 * 1000) {
    throw new Error('Placeholder CA expires within the hour');
  }
  const extension = (id: string, critical: boolean, value: Buffer): Buffer =>
    sequence(oid(id), ...(critical ? [TRUE] : []), octets(value));
  const tbs = sequence(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    positiveInteger(serial),
    algorithm,
    issuer.subject,
    sequence(
      // Never before the CA either, as a freshly made one would otherwise precede it.
      time(
        new Date(
          Math.max(
            options.now.getTime() - 5 * 60 * 1000,
            Date.parse(ca.certificate.validFrom) || 0,
          ),
        ),
      ),
      // Never beyond the CA: some verifiers refuse a leaf that outlives its issuer.
      time(new Date(notAfter)),
    ),
    // A common name is at most 64 characters; a longer host goes in the SAN alone.
    host.length <= 64 ? sequence(set(sequence(oid('2.5.4.3'), utf8(host)))) : sequence(),
    leafSpki,
    tlv(
      0xa3,
      sequence(
        extension('2.5.29.19', true, sequence()),
        extension('2.5.29.14', false, octets(keyIdentifier(leafSpki))),
        extension('2.5.29.35', false, sequence(tlv(0x80, issuer.keyId))),
        // digitalSignature
        extension('2.5.29.15', true, bits(Buffer.from([0x80]), 7)),
        extension('2.5.29.37', false, sequence(oid('1.3.6.1.5.5.7.3.1'))),
        // Critical when the subject is empty, as RFC 5280 requires.
        extension('2.5.29.17', host.length > 64, sequence(tlv(0x82, Buffer.from(host, 'ascii')))),
      ),
    ),
  );
  const signature = sign('sha256', tbs, ca.key);
  const der = sequence(tbs, algorithm, bits(signature));
  const base64 = der.toString('base64').replace(/(.{64})/gu, '$1\n');
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${base64.trimEnd()}\n-----END CERTIFICATE-----\n`,
    key: leaf.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

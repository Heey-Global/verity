import { describe, expect, it } from 'vitest';

import {
  PLACEHOLDER_REDACTION_MARKER,
  PlaceholderRequestRefusedError,
  createBodyPrefixWatch,
  createBodyRedactor,
  redactHeaderValue,
  responseNeedles,
  rewriteRequestHeaders,
  rewriteRequestTarget,
} from './secret-placeholder-rewrite.js';

const PH = `verity-ph-${'A'.repeat(43)}`;
const OTHER = `verity-ph-${'B'.repeat(43)}`;
const VALUE = 'sk_live/secret+value';
const exchange = (placeholder: string): Buffer | undefined =>
  placeholder === PH ? Buffer.from(VALUE) : undefined;

const headers = (...pairs: string[]) => rewriteRequestHeaders(pairs, exchange);

describe('rewriteRequestHeaders', () => {
  it('exchanges a placeholder in a header value', () => {
    expect(headers('Authorization', `Bearer ${PH}`, 'X-Api-Key', PH)).toEqual([
      ['Authorization', `Bearer ${VALUE}`],
      ['X-Api-Key', VALUE],
    ]);
  });

  it('exchanges inside Authorization: Basic after decoding', () => {
    const basic = Buffer.from(`user:${PH}`).toString('base64');
    const [[, value]] = headers('authorization', `Basic ${basic}`) as [[string, string]];
    expect(Buffer.from(value.slice('Basic '.length), 'base64').toString()).toBe(`user:${VALUE}`);
  });

  it('leaves a header without a placeholder as it is', () => {
    const basic = Buffer.from('user:pass').toString('base64');
    expect(headers('Authorization', `Basic ${basic}`, 'Accept', 'application/json')).toEqual([
      ['Authorization', `Basic ${basic}`],
      ['Accept', 'application/json'],
    ]);
  });

  it('drops Host, hop-by-hop headers and Accept-Encoding', () => {
    expect(
      headers(
        'Host',
        'api.example.com',
        'Accept-Encoding',
        'gzip',
        'Proxy-Authorization',
        'x',
        'Connection',
        'close',
      ),
    ).toEqual([]);
  });

  it('drops headers the client names as hop-by-hop', () => {
    expect(
      headers('Connection', 'keep-alive, X-Api-Key', 'X-Api-Key', PH, 'Accept', '*/*'),
    ).toEqual([['Accept', '*/*']]);
  });

  // A placeholder the Safe cannot use must not reach the provider at all.
  it('refuses a placeholder that does not exchange', () => {
    expect(() => headers('Authorization', `Bearer ${OTHER}`)).toThrow(
      PlaceholderRequestRefusedError,
    );
  });

  it('refuses a placeholder in a cookie instead of exchanging it', () => {
    expect(() => headers('Cookie', `session=${PH}`)).toThrow(PlaceholderRequestRefusedError);
    expect(headers('Cookie', 'session=abc')).toEqual([['Cookie', 'session=abc']]);
  });

  it('refuses a prefix the scan cannot use, in any case', () => {
    expect(() => headers('X-Key', `x${PH}`)).toThrow(PlaceholderRequestRefusedError);
    expect(() => headers('X-Key', 'VERITY-PH-short')).toThrow(PlaceholderRequestRefusedError);
    const basic = Buffer.from(`user:x${PH}`).toString('base64');
    expect(() => headers('Authorization', `Basic ${basic}`)).toThrow(
      PlaceholderRequestRefusedError,
    );
  });

  it('refuses a value that would break the header line', () => {
    const broken = (placeholder: string) =>
      placeholder === PH ? Buffer.from('a\r\nX-Injected: 1') : undefined;
    expect(() => rewriteRequestHeaders(['X-Key', PH], broken)).toThrow(
      PlaceholderRequestRefusedError,
    );
  });

  // The HTTP client rejects these bytes too, but with an error that names neither the
  // header nor the placeholder; the gateway refuses every one of them the same way.
  it('refuses any control byte a value brings in, but keeps a tab', () => {
    for (const byte of [0x01, 0x08, 0x0b, 0x1f, 0x7f]) {
      const value = Buffer.from([0x61, byte, 0x62]);
      expect(() =>
        rewriteRequestHeaders(['X-Key', PH], (p) => (p === PH ? value : undefined)),
      ).toThrow(PlaceholderRequestRefusedError);
    }
    expect(
      rewriteRequestHeaders(['X-Key', PH], (p) => (p === PH ? Buffer.from('a\tb') : undefined)),
    ).toEqual([['X-Key', 'a\tb']]);
  });

  // A header name never carries a placeholder, not even on a header that is dropped.
  it('refuses the prefix in a header name, in any case', () => {
    for (const name of [`X-${PH}`, 'VERITY-PH-Key']) {
      expect(() => headers(name, 'value')).toThrow(/placeholder prefix in header name/u);
    }
    expect(() => headers('Connection', 'verity-ph-x', 'verity-ph-x', 'value')).toThrow(
      /placeholder prefix in header name/u,
    );
  });

  it('keeps every byte of a non-ASCII value', () => {
    const bytes = Buffer.from([0xc3, 0xa9, 0x41]);
    const [[, value]] = rewriteRequestHeaders(['X-Key', PH], (p) =>
      p === PH ? bytes : undefined,
    ) as [[string, string]];
    expect(Buffer.from(value, 'latin1')).toEqual(bytes);
  });
});

describe('rewriteRequestTarget', () => {
  it('exchanges a placeholder in a query value, percent-encoded', () => {
    expect(rewriteRequestTarget(`/v1/items?api_key=${PH}&page=2`, exchange)).toBe(
      `/v1/items?api_key=${encodeURIComponent(VALUE)}&page=2`,
    );
  });

  it('percent-encodes every byte of a value that is not UTF-8', () => {
    const bytes = Buffer.from([0xff, 0x41, 0x20, 0x7e]);
    expect(rewriteRequestTarget(`/v?k=${PH}`, (p) => (p === PH ? bytes : undefined))).toBe(
      '/v?k=%FFA%20~',
    );
  });

  it('leaves a target without a placeholder alone', () => {
    expect(rewriteRequestTarget('/v1/items?a=1&b', exchange)).toBe('/v1/items?a=1&b');
  });

  it('refuses a placeholder in the path or a query name, also percent-encoded', () => {
    expect(() => rewriteRequestTarget(`/keys/${PH}`, exchange)).toThrow(
      PlaceholderRequestRefusedError,
    );
    expect(() => rewriteRequestTarget('/keys/%76erity-ph-x', exchange)).toThrow(
      PlaceholderRequestRefusedError,
    );
    expect(() => rewriteRequestTarget(`/v1?${PH}=1`, exchange)).toThrow(
      PlaceholderRequestRefusedError,
    );
    expect(() => rewriteRequestTarget('/v1?k=%76erity-ph-x', exchange)).toThrow(
      PlaceholderRequestRefusedError,
    );
    expect(() => rewriteRequestTarget(`/v1?k=${OTHER}`, exchange)).toThrow(
      PlaceholderRequestRefusedError,
    );
  });

  it('sees an encoded prefix beside a run that is not UTF-8', () => {
    expect(() => rewriteRequestTarget('/keys/%FF%76erity-ph-x', exchange)).toThrow(
      PlaceholderRequestRefusedError,
    );
    expect(() => rewriteRequestTarget('/v1?k=%FF%76erity-ph-x', exchange)).toThrow(
      PlaceholderRequestRefusedError,
    );
  });

  it('refuses an absolute-form target', () => {
    expect(() => rewriteRequestTarget('https://api.example.com/', exchange)).toThrow(
      PlaceholderRequestRefusedError,
    );
  });
});

describe('createBodyPrefixWatch', () => {
  it('finds the prefix split across chunks and in any case', () => {
    const watch = createBodyPrefixWatch();
    expect(watch(Buffer.from('{"key":"VERITY-'))).toBe(false);
    expect(watch(Buffer.from('ph-abc"}'))).toBe(true);
    const clean = createBodyPrefixWatch();
    expect(clean(Buffer.from('verity'))).toBe(false);
    expect(clean(Buffer.from(' ph- nothing'))).toBe(false);
  });
});

describe('response redaction', () => {
  const needles = responseNeedles([Buffer.from(VALUE)]);
  const forms = [
    VALUE,
    JSON.stringify(VALUE).slice(1, -1),
    Buffer.from(VALUE).toString('base64'),
    Buffer.from(VALUE).toString('base64url'),
    encodeURIComponent(VALUE),
    encodeURIComponent(VALUE).toLowerCase(),
    // PHP and Java serializers escape the slash.
    VALUE.replaceAll('/', '\\/'),
  ];

  it.each(forms)('redacts the form %s from a header value', (form) => {
    expect(redactHeaderValue(`token=${form};`, needles)).toBe(
      `token=${PLACEHOLDER_REDACTION_MARKER};`,
    );
  });

  it('redacts a non-ASCII value escaped as \\uXXXX in either case', () => {
    const value = 'clé/€😀';
    const escaped = JSON.stringify(value)
      .slice(1, -1)
      .replace(
        /[\u007f-\uffff]/g,
        (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
      );
    const own = responseNeedles([Buffer.from(value)]);
    for (const form of [
      escaped,
      escaped.toUpperCase().replaceAll('\\U', '\\u'),
      escaped.replaceAll('/', '\\/'),
    ]) {
      expect(redactHeaderValue(`"${form}"`, own)).toBe(`"${PLACEHOLDER_REDACTION_MARKER}"`);
    }
    const plain = Buffer.from(JSON.stringify({ v: value })).toString('latin1');
    expect(redactHeaderValue(plain, own)).toBe(`{"v":"${PLACEHOLDER_REDACTION_MARKER}"}`);
  });

  it('redacts a value split across every chunk boundary', () => {
    const body = Buffer.from(`{"echo":"${VALUE}","b64":"${forms[2]!}"}`);
    for (let cut = 1; cut < body.length; cut++) {
      const redactor = createBodyRedactor(needles);
      const out = Buffer.concat([
        redactor.push(body.subarray(0, cut)),
        redactor.push(body.subarray(cut)),
        redactor.end(),
      ]).toString();
      expect(out).toBe(
        `{"echo":"${PLACEHOLDER_REDACTION_MARKER}","b64":"${PLACEHOLDER_REDACTION_MARKER}"}`,
      );
    }
  });

  // A server-sent event must reach the process when it arrives, not with the next one.
  it('holds back only text that could still become a needle', () => {
    const redactor = createBodyRedactor(needles);
    expect(redactor.push(Buffer.from('data: {"n":1}\n\n')).toString()).toBe('data: {"n":1}\n\n');
    expect(redactor.push(Buffer.from('data: sk_li')).toString()).toBe('data: ');
    expect(redactor.push(Buffer.from('ve/secret+value\n\n')).toString()).toBe(
      `${PLACEHOLDER_REDACTION_MARKER}\n\n`,
    );
  });

  // An upstream may echo the request URL; the value must not come back in the form the
  // gateway wrote it there.
  it('redacts a value in the form the gateway put it into a query', () => {
    for (const raw of [Buffer.from("a!b*c'(d)"), Buffer.from([0xff, 0x41, 0x2a])]) {
      const target = rewriteRequestTarget(`/v?k=${PH}`, (p) => (p === PH ? raw : undefined));
      const echoed = `GET ${target} failed`;
      expect(redactHeaderValue(echoed, responseNeedles([raw]))).toBe(
        `GET /v?k=${PLACEHOLDER_REDACTION_MARKER} failed`,
      );
    }
  });

  it('redacts further strings as they were sent', () => {
    const sent = Buffer.from(`user:${VALUE}`).toString('base64');
    expect(redactHeaderValue(`echo ${sent}`, responseNeedles([Buffer.from(VALUE)], [sent]))).toBe(
      `echo ${PLACEHOLDER_REDACTION_MARKER}`,
    );
  });

  it('passes a body without the value through byte for byte', () => {
    const body = Buffer.from([0x00, 0xff, 0x10, 0x80, ...Buffer.from('plain')]);
    const redactor = createBodyRedactor(needles);
    expect(Buffer.concat([redactor.push(body), redactor.end()])).toEqual(body);
  });
});

import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { expect, it, vi } from 'vitest';
import {
  createPackageArtifactBroker,
  PACKAGE_ARTIFACT_BASE_URL,
  PUBLICATION_METADATA_SLOTS,
  createSlotPool,
} from './package-artifact-broker.js';
import type { BrokeredHttpStreamTransport } from './brokered-http-stream.js';

const bytes = Buffer.from('package archive bytes');
const digest = createHash('sha512').update(bytes).digest('base64');
const manifest = (
  tarball = 'https://registry.npmjs.org/example/-/example-1.0.0.tgz',
  integrity = `sha512-${digest}`,
) => ({
  name: 'example',
  versions: { '1.0.0': { name: 'example', version: '1.0.0', dist: { tarball, integrity } } },
  'dist-tags': { latest: '1.0.0' },
  time: { '1.0.0': '2020-01-01T00:00:00Z' },
});
function response(
  body: unknown,
  statusCode = 200,
  headers: Record<string, string> = {},
): IncomingMessage {
  return Object.assign(
    Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))]),
    { statusCode, headers },
  ) as IncomingMessage;
}
const metadataPath = (path: string) => !path.includes('/-/') && !path.startsWith('/packages/');
function fixture() {
  const transport = vi
    .fn<BrokeredHttpStreamTransport>()
    .mockImplementation(async ({ path }) => response(metadataPath(path) ? manifest() : bytes));
  const broker = createPackageArtifactBroker({ transport });
  const signal = new AbortController().signal;
  const authorized = vi.fn(async () => true);
  const serve = (path: string) => broker.serve(path, signal, authorized);
  return { transport, serve, broker, signal, authorized };
}
const pathOf = (url: string) => new URL(url).pathname.replace('/internal/package-artifacts/', '');
async function selector(f: ReturnType<typeof fixture>): Promise<string> {
  const metadata = JSON.parse((await f.serve('npm/example')).body.toString()) as ReturnType<
    typeof manifest
  >;
  return pathOf(metadata.versions['1.0.0'].dist.tarball);
}

it('rewrites npm metadata to stable content selectors while retaining native age metadata', async () => {
  const f = fixture();
  const metadata = JSON.parse((await f.serve('npm/example')).body.toString()) as ReturnType<
    typeof manifest
  >;
  expect(metadata.time['1.0.0']).toBe('2020-01-01T00:00:00Z');
  const url = new URL(metadata.versions['1.0.0'].dist.tarball);
  expect(url.origin).toBe(PACKAGE_ARTIFACT_BASE_URL);
  expect((await f.serve(pathOf(url.href))).body).toEqual(bytes);
  expect(
    f.transport.mock.calls.every(
      ([input]) => input.headers.authorization === undefined && input.method === 'GET',
    ),
  ).toBe(true);
});

it.each([undefined, 'not-a-date', '2030-01-01T00:00:00Z'])(
  'blocks locked artifact bytes with ineligible publication time %j',
  async (published) => {
    const f = fixture();
    f.transport.mockImplementation(async ({ path }) =>
      response(metadataPath(path) ? { ...manifest(), time: { '1.0.0': published } } : bytes),
    );
    const path = await selector(f);
    await expect(f.serve(path)).rejects.toMatchObject({ status: 409 });
    await expect(f.serve('npm/example/-/example-1.0.0.tgz')).rejects.toMatchObject({ status: 409 });
    expect(f.transport.mock.calls.every(([input]) => metadataPath(input.path))).toBe(true);
  },
);

it('enforces stronger install floors and package-scoped exceptions on download', async () => {
  const f = fixture();
  f.transport.mockImplementation(async ({ path }) =>
    response(
      metadataPath(path)
        ? { ...manifest(), time: { '1.0.0': new Date(Date.now() - 4 * 86400_000).toISOString() } }
        : bytes,
    ),
  );
  const path = await selector(f);
  const policy = {
    minimumAgeDays: 7,
    packages: new Set(['example@1.0.0']),
    exceptions: new Set<string>(),
  };
  await expect(
    f.broker.serve(path, f.signal, f.authorized, PACKAGE_ARTIFACT_BASE_URL, policy),
  ).rejects.toMatchObject({ status: 409 });
  policy.exceptions.add('example@1.0.0');
  expect(
    (await f.broker.serve(path, f.signal, f.authorized, PACKAGE_ARTIFACT_BASE_URL, policy)).body,
  ).toEqual(bytes);
  policy.packages.clear();
  await expect(
    f.broker.serve(path, f.signal, f.authorized, PACKAGE_ARTIFACT_BASE_URL, policy),
  ).rejects.toMatchObject({ status: 403 });
});

it('never treats missing publication metadata as an approved young release', async () => {
  const f = fixture();
  f.transport.mockImplementation(async ({ path }) =>
    response(metadataPath(path) ? { ...manifest(), time: {} } : bytes),
  );
  const path = await selector(f);
  const policy = {
    minimumAgeDays: 3,
    packages: new Set(['example@1.0.0']),
    exceptions: new Set(['example@1.0.0']),
  };
  await expect(
    f.broker.serve(path, f.signal, f.authorized, PACKAGE_ARTIFACT_BASE_URL, policy),
  ).rejects.toMatchObject({ status: 409 });
  expect(f.transport.mock.calls.every(([input]) => metadataPath(input.path))).toBe(true);
});

it('verifies publication facts from large packuments without raising the ordinary metadata cap', async () => {
  const f = fixture();
  f.transport.mockImplementation(async () =>
    response({ ...manifest(), description: 'x'.repeat(3 * 1024 ** 2) }),
  );
  const result = await f.broker.publicationTimes('example', ['1.0.0'], f.signal, f.authorized);
  expect(result.versions).toEqual(new Set(['1.0.0']));
  expect(result.times.get('1.0.0')).toBe('2020-01-01T00:00:00Z');
  await expect(f.serve('npm/example')).rejects.toMatchObject({ status: 413 });
});

it('keeps publication metadata redirects on the provider and rechecks authority', async () => {
  const f = fixture();
  f.transport.mockResolvedValueOnce(
    response('', 302, { location: 'https://foreign.example/example' }),
  );
  await expect(
    f.broker.publicationTimes('example', ['1.0.0'], f.signal, f.authorized),
  ).rejects.toThrow();
  expect(f.transport).toHaveBeenCalledOnce();
  f.transport.mockImplementationOnce(async () => {
    f.authorized.mockResolvedValue(false);
    return response(manifest());
  });
  await expect(
    f.broker.publicationTimes('example', ['1.0.0'], f.signal, f.authorized),
  ).rejects.toMatchObject({ status: 401 });
});

it.each([false, true])(
  'downloads a selected artifact from large packuments (time first: %s)',
  async (timeFirst) => {
    const f = fixture();
    const path = await selector(f);
    const { time, ...data } = manifest();
    const metadata = timeFirst
      ? { time, ...data, description: 'x'.repeat(3 * 1024 ** 2) }
      : { ...data, time, description: 'x'.repeat(3 * 1024 ** 2) };
    f.transport.mockImplementation(async ({ path }) =>
      response(metadataPath(path) ? metadata : bytes),
    );
    expect((await f.serve(path)).body).toEqual(bytes);
    expect((await f.serve('npm/example/-/example-1.0.0.tgz')).body).toEqual(bytes);
  },
);

it('does not retain an earlier selected artifact overwritten by a duplicate version', async () => {
  const f = fixture();
  const path = await selector(f);
  const metadata = manifest();
  const raw = `{"name":"example","versions":{"1.0.0":${JSON.stringify(metadata.versions['1.0.0'])},"1.0.0":null},"time":${JSON.stringify(metadata.time)}}`;
  f.transport.mockImplementation(async () => response(Buffer.from(raw)));
  await expect(f.serve(path)).rejects.toMatchObject({ status: 404 });
});

it('reauthorizes a frozen lockfile selector after broker restart and generation replacement', async () => {
  const f = fixture();
  const path = await selector(f);
  const replacement = createPackageArtifactBroker({ transport: f.transport });
  const currentGenerationAuthorized = vi.fn(async () => true);
  expect((await replacement.serve(path, f.signal, currentGenerationAuthorized)).body).toEqual(
    bytes,
  );
  expect(currentGenerationAuthorized).toHaveBeenCalled();
  const retired = new AbortController();
  retired.abort();
  await expect(
    replacement.serve(path, retired.signal, currentGenerationAuthorized),
  ).rejects.toMatchObject({ status: 401 });
  await expect(replacement.serve(path, f.signal, async () => false)).rejects.toMatchObject({
    status: 401,
  });
});

it('resolves ordinary npm lockfile tarball paths only through current metadata and integrity', async () => {
  const f = fixture();
  expect((await f.serve('npm/example/-/example-1.0.0.tgz')).body).toEqual(bytes);
  await expect(f.serve('npm/example/-/foreign.tgz')).rejects.toMatchObject({ status: 404 });
  f.transport.mockImplementation(async ({ path }) =>
    response(metadataPath(path) ? manifest() : Buffer.from('corrupted')),
  );
  await expect(f.serve('npm/example/-/example-1.0.0.tgz')).rejects.toMatchObject({ status: 502 });
});

it('never returns wrong-integrity bytes or a selector no longer present in provider metadata', async () => {
  const f = fixture();
  const path = await selector(f);
  f.transport.mockImplementation(async ({ path }) =>
    response(metadataPath(path) ? manifest() : Buffer.from('corrupted')),
  );
  await expect(f.serve(path)).rejects.toMatchObject({ status: 502 });
  f.transport.mockImplementation(async () =>
    response(manifest(undefined, `sha512-${Buffer.alloc(64).toString('base64')}`)),
  );
  await expect(f.serve(path)).rejects.toMatchObject({ status: 404 });
});

it('rejects metadata URLs outside fixed provider paths and credential/query smuggling', async () => {
  for (const url of [
    'https://evil.example/example/-/example.tgz',
    'https://registry.npmjs.org:444/example/-/example.tgz',
    'https://user:password@registry.npmjs.org/example/-/example.tgz',
    'https://registry.npmjs.org/example/-/example.tgz?q=payload',
    'https://registry.npmjs.org/other/-/other.tgz',
    'https://registry.npmjs.org/example/-/%2e%2e/other.tgz',
  ]) {
    const f = fixture();
    f.transport.mockImplementation(async () => response(manifest(url)));
    await expect(f.serve('npm/example')).rejects.toThrow();
  }
  const f = fixture();
  for (const path of [
    'npm/../secret',
    'npm/-/publish',
    'https://registry.npmjs.org/example',
    'file/arbitrary',
  ])
    await expect(f.serve(path)).rejects.toThrow();
  expect(f.transport).not.toHaveBeenCalled();
});

it('keeps redirects on the provider and bounds redirect chains and metadata bytes', async () => {
  const f = fixture();
  f.transport.mockImplementation(async () =>
    response('', 302, { location: 'https://evil.example/secret' }),
  );
  await expect(f.serve('npm/example')).rejects.toThrow();
  expect(f.transport).toHaveBeenCalledTimes(1);
  f.transport
    .mockClear()
    .mockImplementation(async () =>
      response('', 302, { location: 'https://registry.npmjs.org/example' }),
    );
  await expect(f.serve('npm/example')).rejects.toMatchObject({ status: 502 });
  expect(f.transport).toHaveBeenCalledTimes(3);
  f.transport.mockImplementation(async () =>
    response({}, 200, { 'content-length': String(2 * 1024 ** 2 + 1) }),
  );
  await expect(f.serve('npm/example')).rejects.toMatchObject({ status: 413 });
});

it('checks current authority after upstream metadata waits and before releasing artifact bytes', async () => {
  const f = fixture();
  f.transport.mockImplementation(async () => {
    f.authorized.mockResolvedValue(false);
    return response(manifest());
  });
  await expect(f.serve('npm/example')).rejects.toMatchObject({ status: 401 });
  const g = fixture();
  const path = await selector(g);
  g.transport.mockImplementation(async ({ path }) => {
    if (!metadataPath(path)) g.authorized.mockResolvedValue(false);
    return response(metadataPath(path) ? manifest() : bytes);
  });
  await expect(g.serve(path)).rejects.toMatchObject({ status: 401 });
});

it('bounds concurrent upstream work without an unbounded wait queue', async () => {
  const f = fixture();
  const waiting: ((value: IncomingMessage) => void)[] = [];
  f.transport.mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
  const first = f.serve('npm/example');
  const second = f.serve('npm/example');
  await vi.waitFor(() => expect(waiting).toHaveLength(2));
  await expect(f.serve('npm/example')).rejects.toMatchObject({ status: 429 });
  waiting.forEach((resolve) => resolve(response(manifest())));
  await Promise.all([first, second]);
});

it('serves PyPI JSON selectors and preserves resolver/release-age fields across restart', async () => {
  const f = fixture();
  const hash = createHash('sha256').update(bytes).digest('hex');
  const data = {
    name: 'Example',
    files: [
      {
        filename: 'example-0.1.tar.bz2',
        url: 'https://files.pythonhosted.org/packages/old/example.tar.bz2',
        hashes: { sha256: hash },
        size: bytes.length,
      },
      {
        filename: 'example-1.0-py3-none-any.whl',
        url: 'https://files.pythonhosted.org/packages/aa/bb/example.whl',
        hashes: { sha256: hash },
        size: bytes.length,
        'upload-time': '2020-01-01T00:00:00Z',
        'requires-python': '>=3.9',
        yanked: 'unsafe',
      },
    ],
  };
  f.transport.mockImplementation(async ({ hostname }) =>
    response(hostname === 'pypi.org' ? data : bytes),
  );
  const result = await f.serve('pypi/simple/example/');
  expect(result.contentType).toBe('application/vnd.pypi.simple.v1+json');
  const metadata = JSON.parse(result.body.toString()) as { files: { url: string }[] };
  expect(metadata.files).toHaveLength(1);
  expect(metadata.files[0]).toMatchObject({
    'upload-time': '2020-01-01T00:00:00Z',
    'requires-python': '>=3.9',
    yanked: 'unsafe',
  });
  const replacement = createPackageArtifactBroker({ transport: f.transport });
  expect(
    (await replacement.serve(pathOf(metadata.files[0]!.url), f.signal, f.authorized)).body,
  ).toEqual(bytes);
});

it('rejects oversized artifacts before buffering and compressed provider metadata', async () => {
  const f = fixture();
  const path = await selector(f);
  f.transport.mockImplementation(async ({ path }) =>
    metadataPath(path)
      ? response(manifest())
      : response(bytes, 200, { 'content-length': String(32 * 1024 ** 2 + 1) }),
  );
  await expect(f.serve(path)).rejects.toMatchObject({ status: 413 });
  f.transport.mockImplementation(async () =>
    response(manifest(), 200, { 'content-encoding': 'gzip' }),
  );
  await expect(f.serve('npm/example')).rejects.toMatchObject({ status: 502 });
});

it('rejects foreign PyPI URLs and omits oversized files from resolvable metadata', async () => {
  const f = fixture();
  const file = {
    filename: 'example-1.whl',
    url: 'https://evil.example/packages/example.whl',
    hashes: { sha256: 'a'.repeat(64) },
    size: 1,
  };
  f.transport.mockImplementation(async () => response({ name: 'example', files: [file] }));
  await expect(f.serve('pypi/simple/example/')).rejects.toThrow();
  f.transport.mockImplementation(async () =>
    response({ name: 'example', files: [{ ...file, size: 32 * 1024 ** 2 + 1 }] }),
  );
  expect(JSON.parse((await f.serve('pypi/simple/example/')).body.toString())).toMatchObject({
    files: [],
  });
});

it('keeps npm audit on a fixed schema-validated endpoint without publishing or redirects', async () => {
  const f = fixture();
  const advisory = {
    name: 'example',
    id: 1,
    severity: 'high',
    vulnerable_versions: '<2.0.0',
    title: 'Example advisory',
    url: 'https://github.com/advisories/example',
  };
  f.transport.mockImplementation(async () => response({ example: [advisory] }));
  expect(
    JSON.parse(
      (await f.broker.advisories({ example: ['1.0.0'] }, f.signal, f.authorized)).body.toString(),
    ),
  ).toEqual({ example: [advisory] });
  expect(f.transport.mock.calls[0]?.[0]).toMatchObject({
    hostname: 'registry.npmjs.org',
    path: '/-/npm/v1/security/advisories/bulk',
    method: 'POST',
    body: Buffer.from('{"example":["1.0.0"]}'),
  });
  expect(f.transport.mock.calls[0]?.[0].headers.authorization).toBeUndefined();
  for (const input of [
    { action: 'publish' },
    { 'https://evil.example': ['1.0.0'] },
    { example: ['version with payload'] },
    { example: Array.from({ length: 101 }, () => '1.0.0') },
  ])
    await expect(f.broker.advisories(input, f.signal, f.authorized)).rejects.toThrow();
  expect(f.transport).toHaveBeenCalledTimes(1);
  f.transport.mockImplementation(async () =>
    response('', 302, { location: 'https://evil.example' }),
  );
  await expect(
    f.broker.advisories({ example: ['1.0.0'] }, f.signal, f.authorized),
  ).rejects.toMatchObject({ status: 502 });
});

it('requests compressed publication metadata', async () => {
  const f = fixture();
  await f.broker.publicationTimes('example', ['1.0.0'], f.signal, f.authorized);
  expect(f.transport.mock.calls[0]![0].headers['accept-encoding']).toBe('gzip');
});

it('queues publication lookups beyond the metadata slots instead of rejecting them', async () => {
  // Verification fans out over many names. Rejecting the overflow with 429 would
  // fail an install whenever two projects verify at the same time.
  const f = fixture();
  let active = 0;
  let peak = 0;
  const releases: (() => void)[] = [];
  f.transport.mockImplementation(async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise<void>((done) => releases.push(done));
    active--;
    return response(manifest());
  });
  const lookups = Array.from({ length: PUBLICATION_METADATA_SLOTS + 3 }, () =>
    f.broker.publicationTimes('example', ['1.0.0'], f.signal, f.authorized),
  );
  let settled = false;
  const all = Promise.all(lookups).finally(() => {
    settled = true;
  });
  while (!settled) {
    await new Promise((done) => setTimeout(done, 5));
    releases.splice(0).forEach((release) => release());
  }
  const results = await all;
  expect(results.every((result) => result.versions.has('1.0.0'))).toBe(true);
  expect(peak).toBe(PUBLICATION_METADATA_SLOTS);
});

it('hands a freed slot to the oldest waiter before any newcomer', async () => {
  // Waiting for a slot has no timeout. If a newcomer arriving right after a release
  // could take the slot ahead of the queue, a waiter could be overtaken forever.
  const pool = createSlotPool(1);
  const signal = new AbortController().signal;
  const order: string[] = [];
  const first = await pool.acquire(signal);
  const waiting = pool.acquire(signal).then((release) => {
    order.push('waiting');
    return release;
  });
  await Promise.resolve();
  first();
  const newcomer = pool.acquire(signal).then((release) => {
    order.push('newcomer');
    return release;
  });
  (await waiting)();
  (await newcomer)();
  expect(order).toEqual(['waiting', 'newcomer']);
});

it('passes a handed-over slot on when its waiter was aborted before resuming', async () => {
  const pool = createSlotPool(1);
  const signal = new AbortController().signal;
  const first = await pool.acquire(signal);
  const controller = new AbortController();
  const aborted = pool.acquire(controller.signal);
  const next = pool.acquire(signal);
  await Promise.resolve();
  first();
  controller.abort();
  await expect(aborted).rejects.toMatchObject({ status: 401 });
  const release = await next;
  release();
  // The slot is free again: a fresh acquire succeeds immediately.
  (await pool.acquire(signal))();
});

it('stops waiting for a metadata slot when the request is aborted', async () => {
  const f = fixture();
  const releases: (() => void)[] = [];
  f.transport.mockImplementation(async () => {
    await new Promise<void>((done) => releases.push(done));
    return response(manifest());
  });
  const held = Array.from({ length: PUBLICATION_METADATA_SLOTS }, () =>
    f.broker.publicationTimes('example', ['1.0.0'], f.signal, f.authorized),
  );
  const controller = new AbortController();
  const waiting = f.broker.publicationTimes('example', ['1.0.0'], controller.signal, f.authorized);
  // A live lookup queued behind the aborted one must get the next free slot.
  const live = f.broker.publicationTimes('example', ['1.0.0'], f.signal, f.authorized);
  controller.abort();
  await expect(waiting).rejects.toMatchObject({ status: 401 });
  // Poll instead of sleeping once, so a slow runner cannot fail the ordering.
  const until = async (condition: () => boolean) => {
    for (let waited = 0; !condition() && waited < 5000; waited += 5)
      await new Promise((done) => setTimeout(done, 5));
  };
  await until(() => releases.length === PUBLICATION_METADATA_SLOTS);
  releases.shift()!();
  // The freed slot went to the live lookup, which is now waiting on the registry.
  await until(() => releases.length === PUBLICATION_METADATA_SLOTS);
  expect(releases).toHaveLength(PUBLICATION_METADATA_SLOTS);
  releases.splice(0).forEach((release) => release());
  await Promise.all([...held, live]);
});

it('checks the security fix digest against fresh registry metadata', async () => {
  const f = fixture();
  f.transport.mockImplementation(async ({ path }) =>
    response(
      metadataPath(path) ? { ...manifest(), time: { '1.0.0': new Date().toISOString() } } : bytes,
    ),
  );
  const path = await selector(f);
  const proof = { base: 'old', target: 'new', integrity: 'sha512-' + digest, advisory: 'fixture' };
  const policy = {
    minimumAgeDays: 3,
    packages: new Set(['example@1.0.0']),
    exceptions: new Set<string>(),
    securityUpdates: new Map([['example@1.0.0', proof]]),
  };
  const serve = () =>
    f.broker.serve(path, f.signal, f.authorized, PACKAGE_ARTIFACT_BASE_URL, policy);
  expect((await serve()).body).toEqual(bytes);
  proof.integrity = 'wrong';
  await expect(serve()).rejects.toMatchObject({ status: 409 });
});

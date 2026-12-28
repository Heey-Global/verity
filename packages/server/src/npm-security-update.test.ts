import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { verifySecurityUpdates } from './npm-security-update.js';
import { npmReleaseEligibility } from './package-install-grants.js';

const integrity = 'sha512-' + Buffer.alloc(64).toString('base64');
const entry = (version: string) => ({
  version,
  integrity,
  resolved: 'https://registry.npmjs.org/example/-/example-' + version + '.tgz',
});
const source = (v: string, extra = {}) =>
  JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/example': entry(v), ...extra } });
const id = 'example@1.5.0';
const vulnerability = {
  package: { ecosystem: 'npm', name: 'example' },
  vulnerable_version_range: '>= 1.4.0, < 1.5.0',
  first_patched_version: '1.5.0',
};
const record = {
  ghsa_id: 'GHSA-2222-3333-4444',
  type: 'reviewed',
  github_reviewed_at: '2025-01-01T00:00:00Z',
  withdrawn_at: null,
  vulnerabilities: [vulnerability],
};
const target = 'a'.repeat(40);
const base = 'b'.repeat(40);
function setup(records: unknown = [record], current = source('1.5.0'), previous = source('1.4.5')) {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ id: 42 }))
    .mockResolvedValueOnce(Response.json([{ sha: target, parents: [{ sha: base }] }]))
    .mockResolvedValueOnce(new Response(current))
    .mockResolvedValueOnce(new Response(previous))
    .mockResolvedValueOnce(Response.json(records));
  vi.stubGlobal('fetch', request);
  const input = {
    projectId: 'p',
    owner: 'owner',
    repo: 'repo',
    packages: new Set([id]),
    young: new Set([id]),
    lockHash: createHash('sha256').update(current).digest('hex'),
    signal: new AbortController().signal,
  };
  return { request, input, run: () => verifySecurityUpdates(input, 'fixture', '42') };
}
afterEach(() => vi.unstubAllGlobals());

it('binds a reviewed fix to both commits and the selected artifact', async () => {
  const f = setup();
  expect((await f.run()).get(id)).toEqual({ base, target, integrity, advisory: record.ghsa_id });
  expect(f.request.mock.calls[3]?.[0]).toContain('ref=' + base);
  expect(f.request.mock.calls[4]?.[0]).toContain('affects=example');
});
it.each([
  { withdrawn_at: '2025-01-02T00:00:00Z' },
  { type: 'unreviewed' },
  { github_reviewed_at: null },
  ...[
    { first_patched_version: '1.4.9' },
    { first_patched_version: null },
    { vulnerable_version_range: '< 1.4.5' },
    { vulnerable_version_range: '<= 1.5.0' },
    { package: { ecosystem: 'npm', name: 'other' } },
    { vulnerable_version_range: 'invalid' },
  ].map((change) => ({ vulnerabilities: [{ ...vulnerability, ...change }] })),
])('keeps the gate for invalid evidence %j', async (change) => {
  expect((await setup([{ ...record, ...change }]).run()).size).toBe(0);
});
it('rejects conflicting records and unavailable advisory responses', async () => {
  const conflict = {
    ...record,
    vulnerabilities: [{ ...vulnerability, vulnerable_version_range: '>= 1.5.0' }],
  };
  expect((await setup([record, conflict]).run()).size).toBe(0);
  const f = setup();
  f.request
    .mockReset()
    .mockResolvedValueOnce(Response.json({ id: 42 }))
    .mockResolvedValueOnce(Response.json([{ sha: target, parents: [{ sha: base }] }]))
    .mockResolvedValueOnce(new Response(source('1.5.0')))
    .mockResolvedValueOnce(new Response(source('1.4.5')))
    .mockRejectedValueOnce(new Error('timeout'));
  expect((await f.run()).size).toBe(0);
});
it('rejects changed hashes, additional paths, new dependencies and incomplete package lists', async () => {
  const changed = setup();
  changed.input.lockHash = '0'.repeat(64);
  expect((await changed.run()).size).toBe(0);
  const extra = source('1.5.0', { 'node_modules/other/node_modules/example': entry('1.5.0') });
  expect((await setup([record], extra).run()).size).toBe(0);
  expect(
    (await setup([record], undefined, JSON.stringify({ lockfileVersion: 3, packages: {} })).run())
      .size,
  ).toBe(0);
  const missing = setup();
  missing.input.packages.clear();
  expect((await missing.run()).size).toBe(0);
});
it('expires the normal gate at exactly 72 hours', () => {
  const date = '2026-01-01T00:00:00Z';
  const end = Date.parse(date) + 3 * 86400000;
  expect(npmReleaseEligibility(date, 3, end - 1).eligible).toBe(false);
  expect(npmReleaseEligibility(date, 3, end).eligible).toBe(true);
});

it('keeps #3803 on the ordinary path without independent evidence', async () => {
  const forge = (v: string) => source(v).replaceAll('example', 'node-forge');
  const f = setup([], forge('1.5.0'), forge('1.4.5'));
  f.input.packages = new Set(['node-forge@1.5.0']);
  f.input.young = f.input.packages;
  expect((await f.run()).size).toBe(0);
  expect(f.request.mock.calls[4]?.[0]).toContain('affects=node-forge');
});

it('does not extend the exception to a different version of the same package', async () => {
  const other = { 'node_modules/other/node_modules/example': entry('1.4.6') };
  const f = setup([record], source('1.5.0', other), source('1.4.5', other));
  f.input.packages.add('example@1.4.6');
  f.input.young.add('example@1.4.6');
  expect([...(await f.run()).keys()]).toEqual([id]);
});

it('walks only the first parent past unrelated commits and merges', async () => {
  const tip = 'c'.repeat(40);
  const topic = 'd'.repeat(40);
  const f = setup();
  f.request
    .mockReset()
    .mockResolvedValueOnce(Response.json({ id: 42 }))
    .mockResolvedValueOnce(Response.json([{ sha: tip, parents: [{ sha: target }] }]))
    .mockResolvedValueOnce(new Response(source('1.5.0')))
    .mockResolvedValueOnce(new Response(source('1.5.0')))
    .mockResolvedValueOnce(Response.json({ sha: target, parents: [{ sha: base }, { sha: topic }] }))
    .mockResolvedValueOnce(new Response(source('1.4.5')))
    .mockResolvedValueOnce(Response.json([record]));
  expect((await f.run()).get(id)).toMatchObject({ base, target });
  expect(f.request.mock.calls[1]?.[0]).toMatch(/\/commits\?per_page=1$/u);
  expect(f.request.mock.calls[5]?.[0]).toContain('ref=' + base);
});

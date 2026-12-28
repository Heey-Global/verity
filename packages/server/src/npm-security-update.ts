import { createHash } from 'node:crypto';
import { z } from 'zod';
import { npmPackageIdentity } from './package-install-grants.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/u);
const commit = z.object({ sha, parents: z.array(z.object({ sha })).min(1) });
const lock = z.object({
  lockfileVersion: z.union([z.literal(2), z.literal(3)]),
  packages: z.record(
    z.string(),
    z.object({
      version: z.string().optional(),
      name: z.string().optional(),
      link: z.boolean().optional(),
      resolved: z.string().optional(),
      integrity: z.string().optional(),
    }),
  ),
});
const advisory = z.object({
  ghsa_id: z.string().regex(/^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/u),
  type: z.literal('reviewed'),
  github_reviewed_at: z.string().datetime(),
  withdrawn_at: z.null(),
  vulnerabilities: z
    .array(
      z.object({
        package: z.object({ ecosystem: z.string(), name: z.string() }),
        vulnerable_version_range: z.string().min(1).max(512),
        first_patched_version: z.string().nullable(),
      }),
    )
    .min(1),
});
type Entry = z.infer<typeof lock>['packages'][string];
export interface SecurityUpdateRequest {
  projectId: string;
  owner: string;
  repo: string;
  lockHash: string;
  packages: ReadonlySet<string>;
  young: ReadonlySet<string>;
  signal: AbortSignal;
}
export interface SecurityEvidence {
  base: string;
  target: string;
  integrity: string;
  advisory: string;
}

// Accept only stable triples and explicit conjunctive comparisons. Unknown
// syntax cannot prove either inclusion or exclusion.
function version(value: string) {
  if (!/^(?:0|[1-9]\d{0,14})(?:\.(?:0|[1-9]\d{0,14})){2}$/u.test(value))
    throw new Error('Unsupported npm version');
  return value.split('.').reduce((n, part) => n * 1000000000000000n + BigInt(part), 0n);
}
function affected(range: string, value: bigint) {
  return range
    .split(',')
    .map((part) => {
      const match = /^(<=|>=|<|>|=)?\s*([\d.]+)$/u.exec(part.trim());
      if (!match) throw new Error('Unsupported advisory range');
      const bound = version(match[2]!);
      switch (match[1]) {
        case '<':
          return value < bound;
        case '>':
          return value > bound;
        case '<=':
          return value <= bound;
        case '>=':
          return value >= bound;
        default:
          return value === bound;
      }
    })
    .every(Boolean);
}
function evidence(data: unknown, name: string, old: string, next: string) {
  const before = version(old);
  const after = version(next);
  if (before >= after) return;
  let proof: string | undefined;
  for (const record of z.array(advisory).parse(data)) {
    const entries = record.vulnerabilities.filter(
      (v) => v.package.ecosystem === 'npm' && v.package.name === name,
    );
    if (!entries.length || Date.parse(record.github_reviewed_at) > Date.now()) return;
    for (const entry of entries) {
      if (affected(entry.vulnerable_version_range, after)) return;
      if (affected(entry.vulnerable_version_range, before)) {
        if (entry.first_patched_version !== next) return;
        proof = record.ghsa_id;
      }
    }
  }
  return proof;
}

function registry(entry: Entry, name: string) {
  return (
    !entry.link &&
    (!entry.name || entry.name === name) &&
    entry.resolved ===
      'https://registry.npmjs.org/' +
        name +
        '/-/' +
        name.split('/').at(-1) +
        '-' +
        entry.version +
        '.tgz' &&
    /^sha512-[A-Za-z0-9+/]{86}==$/u.test(entry.integrity ?? '')
  );
}

async function github(path: string, token: string, signal: AbortSignal, raw = false) {
  const response = await fetch('https://api.github.com' + path, {
    redirect: 'error',
    signal,
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
    },
  });
  if (
    response.status !== 200 ||
    !response.body ||
    (!raw && path.startsWith('/advisories') && response.headers.has('link'))
  ) {
    await response.body?.cancel();
    throw new Error('Incomplete GitHub evidence');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > (raw ? 8 : 2) * 1024 * 1024) throw new Error('GitHub evidence too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function verifySecurityUpdates(
  input: SecurityUpdateRequest,
  token: string,
  repositoryId: string,
) {
  const result = new Map<string, SecurityEvidence>();
  if (!/^[\w.-]+\/[\w.-]+$/u.test(input.owner + '/' + input.repo) || !/^\d+$/u.test(repositoryId))
    return result;
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(12000)]);
  const root = '/repos/' + input.owner + '/' + input.repo;
  const json = async (path: string): Promise<unknown> =>
    JSON.parse(await github(path, token, signal));
  const repo = z.object({ id: z.number().int().positive() }).parse(await json(root));
  if (String(repo.id) !== repositoryId) return result;
  // Start at the default branch tip. A path-filtered history can follow a
  // merged topic branch and invent an upgrade never made on the mainline.
  const [tip] = z
    .array(commit)
    .length(1)
    .parse(await json(root + '/commits?per_page=1'));
  let target = tip!.sha;
  let base = tip!.parents[0]!.sha;
  const read = (ref: string) =>
    github(root + '/contents/package-lock.json?ref=' + ref, token, signal, true);
  const source = await read(target);
  if (createHash('sha256').update(source).digest('hex') !== input.lockHash) return result;
  const current = lock.parse(JSON.parse(source)).packages;
  let priorSource = await read(base);
  for (let depth = 1; priorSource === source; depth++) {
    if (depth >= 8) return result;
    const parent = commit.parse(await json(root + '/git/commits/' + base));
    if (parent.sha !== base) return result;
    target = base;
    base = parent.parents[0]!.sha;
    priorSource = await read(base);
  }
  const previous = lock.parse(JSON.parse(priorSource)).packages;
  const seen = new Set<string>();
  const candidates = new Map<
    string,
    { name: string; old: string; next: string; integrity: string }
  >();
  const ambiguous = new Set<string>();
  for (const [path, entry] of Object.entries(current)) {
    const index = path.lastIndexOf('node_modules/');
    if (index < 0 || entry.link || entry.resolved?.startsWith('file:')) continue;
    const name = path.slice(index + 'node_modules/'.length);
    if (!entry.version) return result;
    const id = npmPackageIdentity(entry.name ?? name, entry.version);
    if (!input.packages.has(id)) return result;
    seen.add(id);
    if (!input.young.has(id)) continue;
    const prior = previous[path];
    if (!prior?.version || !registry(prior, name) || !registry(entry, name) || candidates.has(id)) {
      ambiguous.add(id);
      continue;
    }
    if (prior.version !== entry.version)
      candidates.set(id, {
        name,
        old: prior.version,
        next: entry.version,
        integrity: entry.integrity!,
      });
    else ambiguous.add(id);
  }
  if (seen.size !== input.packages.size || candidates.size > 10) return result;
  for (const [id, candidate] of candidates) {
    if (ambiguous.has(id)) continue;
    try {
      const query = new URLSearchParams({
        type: 'reviewed',
        ecosystem: 'npm',
        affects: candidate.name,
        per_page: '100',
      });
      const proof = evidence(
        await json('/advisories?' + query.toString()),
        candidate.name,
        candidate.old,
        candidate.next,
      );
      if (proof) result.set(id, { base, target, integrity: candidate.integrity, advisory: proof });
    } catch {
      // Unavailable, withdrawn or unparseable evidence keeps the manual gate.
    }
  }
  return result;
}

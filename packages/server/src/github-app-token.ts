import {
  checkCommitStatusPermission,
  type CommitStatusPermission,
} from './github-permission-check.js';
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  AmbiguousGitHubRepositoryError,
  LOCAL_PROJECT_OWNER,
  type ProjectRecord,
} from '@verity/store';
import type { HttpFetch } from './github.js';

/** Result of a live GitHub-App credential validation (`POST /github/app/validate`).
 *  On success it MAY carry SAFE, non-secret confirmation (the installation's
 *  account login) so the UI can echo "connected to @acme". It NEVER carries the
 *  minted token, the JWT, or the PEM — the failure `error` is a fixed, redacted
 *  message, never a GitHub response body (those can echo the signed JWT). */
export interface GitHubAppValidateResult {
  ok: boolean;
  commitStatusPermission?: CommitStatusPermission;
  /** SAFE confirmation on success: the installation account login (e.g. an org or
   *  user handle). Absent when GitHub omits it. Never a token/PEM. */
  accountLogin?: string;
  /** Redacted, human-readable failure reason on `ok === false`. Fixed messages
   *  only — never a raw GitHub body. */
  error?: string;
}

interface GitHubInstallationTokenAccount {
  login?: unknown;
}
interface GitHubInstallationTokenResponse {
  token?: unknown;
  account?: GitHubInstallationTokenAccount | null;
}

interface GitHubAppTokenResponse {
  token?: unknown;
  repositories?: unknown;
}

/** A failed installation-token request. The message names only the HTTP status. */
export class GitHubAppTokenMintError extends Error {
  constructor(readonly status: number) {
    super(`GitHub App token mint failed: HTTP ${String(status)}`);
    this.name = 'GitHubAppTokenMintError';
  }
}

/** GitHub refused a mint by the repository ID Verity recorded for a name, and the
 *  name could not be verified as a deleted-and-recreated replacement either. */
export class GitHubRepositoryIdRefusedError extends GitHubAppTokenMintError {
  constructor(
    readonly repositoryId: string,
    cause?: unknown,
  ) {
    super(422);
    if (cause !== undefined) this.cause = cause;
    this.name = 'GitHubRepositoryIdRefusedError';
  }
}

/**
 * Translate a failed repository-scoped mint into a response the operator can act
 * on. GitHub answers 422 when the installation does not cover the repository (or
 * has not approved the requested permissions); a picker that lists the repository
 * from an earlier listing gives no hint of that, so the reason must reach the UI.
 */
export function describeGitHubProjectTokenMintFailure(
  error: unknown,
  target: { owner: string; repo: string },
): { statusCode: number; error: string } {
  const name = `${target.owner}/${target.repo}`;
  if (error instanceof AmbiguousGitHubRepositoryError)
    return {
      statusCode: 409,
      error: `Verity has more than one GitHub repository recorded under ${name}, so it cannot tell which one is meant. An administrator has to correct the stale project or project repository record for ${name} (the server log names the conflict), then try again.`,
    };
  if (error instanceof GitHubRepositoryIdRefusedError)
    return {
      statusCode: 409,
      error: `GitHub refuses a token for repository ID ${error.repositoryId}, which Verity has recorded for ${name} (HTTP 422). Verity follows a repository that was deleted and recreated under the same name automatically, but could not confirm that here: the old repository may still exist, or ${name} is not reachable for the Verity GitHub App. Check that the app installation includes ${name} and that no permission request is waiting for approval; if the repository was transferred or renamed, an administrator has to correct the project or project repository record for ${name}, then try again.`,
    };
  // Other failures (key parsing, network, repository identity) may name internal
  // details; the caller logs them, the response stays generic.
  if (!(error instanceof GitHubAppTokenMintError))
    return {
      statusCode: 502,
      error: `Could not get a GitHub token for ${name}. Check the server log, then try again.`,
    };
  if (error.status === 422)
    return {
      statusCode: 409,
      // A refused recorded ID is reported above; this is a mint by name.
      error: `GitHub refused a token for ${name} (HTTP 422). Either the Verity GitHub App installation for ${target.owner} does not include this repository, or a permission request is waiting for approval on GitHub. Check the installation's repository access on GitHub, then try again.`,
    };
  if (error.status === 401 || error.status === 403 || error.status === 404)
    return {
      statusCode: 502,
      error: `GitHub rejected the Verity GitHub App (HTTP ${String(error.status)}). Check the app installation and its private key in Verity's GitHub settings, then try again.`,
    };
  return {
    statusCode: 502,
    error: `GitHub could not issue a token for ${name} (HTTP ${String(error.status)}). Try again later.`,
  };
}

/** A repository a minted token covers, as GitHub reported it. */
interface GitHubTokenRepository {
  id: string;
  owner: string;
  repo: string;
}

/**
 * Stable repository identity for project token mints (see
 * `GitHubRepositoryIdentityStore`). A recorded ID scopes the token by
 * `repository_ids`, which keeps working after the repository is renamed;
 * `reconcile` records what GitHub reported so the stored name follows.
 */
export interface GitHubRepositoryIdentity {
  lookup(owner: string, repo: string): Promise<string | undefined>;
  reconcile(observation: {
    requestedOwner: string;
    requestedRepo: string;
    id: string;
    owner: string;
    repo: string;
    /** GitHub redirected the requested name to this repository (a confirmed rename). */
    redirected?: boolean;
  }): Promise<void>;
  /** Move rows still bound to `previousId` under `owner/repo` to `id`: the repository
   *  behind the old ID is gone and a new one holds the same name. Resolves the IDs
   *  of the projects that moved. */
  replaceDeleted?(replacement: {
    owner: string;
    repo: string;
    previousId: string;
    id: string;
  }): Promise<readonly string[]>;
}

/** Resolved GitHub App credentials for one mint call: the App id, the private
 *  key CONTENT (PEM), and the installation to mint against. */
export interface GitHubAppCreds {
  appId: string;
  privateKey: string;
  installationId: string;
}

export interface GitHubAppProjectTokenMintOptions {
  /** Static fallback creds from deployment config (file-based private key).
   *  Optional when {@link GitHubAppProjectTokenMintOptions.resolveCreds} is set. */
  appId?: string | undefined;
  privateKeyPath?: string | undefined;
  defaultInstallationId?: string | undefined;
  /** Preferred per-call creds source (e.g. the encrypted DB settings). Read
   *  fresh on every call so a rotated key or a re-configured App is picked up
   *  without a server restart. Returns undefined to defer to the static
   *  file-based fallback above. */
  resolveCreds?: (() => Promise<GitHubAppCreds | undefined>) | undefined;
  /** Optional least-privilege permission subset for the minted token (GitHub App
   *  installation-token `permissions` body param, e.g.
   *  `{ issues: 'write' }`). Each requested
   *  permission must be within what the installation was granted. Omit → the token
   *  inherits the FULL granted installation permission set (the default). GitHub
   *  always adds `metadata: read` regardless. Values are
   *  GitHub's fixed access levels — a typo'd level is a compile error, not a runtime
   *  422 that would surface as a 500. */
  permissions?: Record<string, 'read' | 'write' | 'admin'> | undefined;
  apiBaseUrl?: string | undefined;
  fetch?: HttpFetch | undefined;
  readFile?: ((path: string) => string) | undefined;
  now?: (() => number) | undefined;
  timeoutMs?: number | undefined;
  /** Backoff before retrying transient GitHub 5xx responses. Empty disables retries. */
  retryDelaysMs?: readonly number[] | undefined;
  sleep?: ((delayMs: number) => Promise<void>) | undefined;
  /** Rename-stable repository identity. Without it tokens are scoped by name only. */
  repositoryIdentity?: GitHubRepositoryIdentity | undefined;
  /** Reports a failed identity write; the minted token is still returned. */
  onIdentityError?: ((error: unknown) => void) | undefined;
}

/** `kind` is OPTIONAL because two callers hold only a repo coordinate, not a
 *  project row: the gh-token broker endpoint mints from the capability binding
 *  (`{owner, repo}`), and the memo wrapper keys on the same pair. Both are still
 *  covered by the reserved-owner half of the local-project check below. */
export type GitHubProjectTokenMint = (
  project: Pick<ProjectRecord, 'owner' | 'repo'> &
    Partial<Pick<ProjectRecord, 'kind' | 'githubRepositoryId'>>,
) => Promise<string | undefined>;

export type GitHubInstallationTokenMint = () => Promise<string | undefined>;

export interface CachedGitHubProjectTokenMint extends GitHubProjectTokenMint {
  /** Reuse cached successes, but preserve mint failures for callers that must fail closed. */
  strict: GitHubProjectTokenMint;
}

export const PROJECT_GITHUB_TOKEN_PERMISSIONS = {
  contents: 'write',
  pull_requests: 'write',
  // Manage the repository's issues from `gh`, including comments and metadata.
  issues: 'write',
  checks: 'read',
  // Monitor and administer Actions workflow runs (`gh run view/watch/rerun/cancel`).
  actions: 'write',
  // Push changes to `.github/workflows/*` files. GitHub refuses any bot push that
  // creates or updates a workflow file unless the token carries `workflows: write`,
  // so agents editing CI need this grant. Requires the App installation to have
  // approved the Workflows permission (else the token mint 422s — see validate()).
  workflows: 'write',
} as const satisfies Record<string, 'read' | 'write' | 'admin'>;

/** Least-privilege permission set for the registry (ghcr.io) token the provisioner
 *  mints to authenticate devcontainer builds — pull the PRIVATE verity-sandbox-toolkit
 *  Feature + base image as the App. Requires the App to be granted `packages: read`. */
export const REGISTRY_GITHUB_TOKEN_PERMISSIONS = {
  packages: 'read',
} as const satisfies Record<string, 'read' | 'write' | 'admin'>;

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function createGitHubAppJwt(appId: string, privateKey: string, nowMs: number): string {
  const issuedAt = Math.floor(nowMs / 1000) - 60;
  const expiresAt = issuedAt + 540;
  const header = base64UrlJson({ alg: 'RS256', typ: 'JWT' });
  const payload = base64UrlJson({ iat: issuedAt, exp: expiresAt, iss: appId });
  const input = `${header}.${payload}`;
  const signature = createSign('RSA-SHA256').update(input).sign(privateKey, 'base64url');
  return `${input}.${signature}`;
}

function tokenEndpoint(apiBaseUrl: string, installationId: string): string {
  return `${apiBaseUrl.replace(/\/+$/, '')}/app/installations/${encodeURIComponent(
    installationId,
  )}/access_tokens`;
}

function staticGitHubAppCreds(
  opts: Pick<
    GitHubAppProjectTokenMintOptions,
    'appId' | 'privateKeyPath' | 'defaultInstallationId'
  >,
  readFile: (path: string) => string,
): GitHubAppCreds | undefined {
  return opts.appId && opts.privateKeyPath && opts.defaultInstallationId
    ? {
        appId: opts.appId,
        privateKey: readFile(opts.privateKeyPath),
        installationId: opts.defaultInstallationId,
      }
    : undefined;
}

async function mintGitHubAppInstallationToken(
  opts: GitHubAppProjectTokenMintOptions,
  body: Record<string, unknown>,
): Promise<string | undefined> {
  return (await requestGitHubAppInstallationToken(opts, body))?.token;
}

function tokenRepositories(payload: GitHubAppTokenResponse): GitHubTokenRepository[] {
  if (!Array.isArray(payload.repositories)) return [];
  return payload.repositories.flatMap((raw: unknown) => {
    if (raw === null || typeof raw !== 'object') return [];
    const { id, name, owner } = raw as { id?: unknown; name?: unknown; owner?: unknown };
    const login =
      owner !== null && typeof owner === 'object'
        ? (owner as { login?: unknown }).login
        : undefined;
    return typeof id === 'number' &&
      Number.isSafeInteger(id) &&
      id > 0 &&
      typeof name === 'string' &&
      name !== '' &&
      typeof login === 'string' &&
      login !== ''
      ? [{ id: String(id), owner: login.toLowerCase(), repo: name.toLowerCase() }]
      : [];
  });
}

async function requestGitHubAppInstallationToken(
  opts: GitHubAppProjectTokenMintOptions,
  body: Record<string, unknown>,
): Promise<{ token: string | undefined; repositories: GitHubTokenRepository[] } | undefined> {
  const doFetch = opts.fetch ?? fetch;
  const readFile = opts.readFile ?? ((path: string): string => readFileSync(path, 'utf8'));
  const now = opts.now ?? ((): number => Date.now());
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const retryDelaysMs = opts.retryDelaysMs ?? [250, 1_000];
  const sleep =
    opts.sleep ??
    ((delayMs: number): Promise<void> =>
      new Promise((resolve) => {
        setTimeout(resolve, delayMs);
      }));
  const apiBaseUrl = opts.apiBaseUrl ?? 'https://api.github.com';

  // Prefer the app-configured (DB) creds; fall back to the deployment file.
  // The static path reads the key file per call so it survives key rotation.
  const creds = (await opts.resolveCreds?.()) ?? staticGitHubAppCreds(opts, readFile);
  if (creds === undefined) return undefined;
  const jwt = createGitHubAppJwt(creds.appId, creds.privateKey, now());
  const url = tokenEndpoint(apiBaseUrl, creds.installationId);
  const init = {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${jwt}`,
      'Content-Type': 'application/json',
      'User-Agent': 'verity',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify(body),
  } as const;
  let res;
  for (let attempt = 0; ; attempt += 1) {
    res = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) break;
    // Failed responses are never read. Release Undici's connection before either
    // retrying or throwing instead of leaving their bodies attached to the pool.
    await res.body?.cancel().catch(() => undefined);
    const delayMs = retryDelaysMs[attempt];
    if (res.status < 500 || res.status >= 600 || delayMs === undefined) {
      throw new GitHubAppTokenMintError(res.status);
    }
    await sleep(delayMs);
  }
  const payload = (await res.json()) as GitHubAppTokenResponse;
  return {
    token:
      typeof payload.token === 'string' && payload.token.length > 0 ? payload.token : undefined,
    repositories: tokenRepositories(payload),
  };
}

/**
 * Find the ID of a repository GitHub knows to have been renamed away from
 * `owner/repo`. GitHub answers a renamed repository's old API path with a
 * permanent redirect to `/repositories/<id>`; a name that now belongs to another
 * repository answers 200 instead and is NOT followed. Uses a metadata-only
 * installation token, which sees nothing outside the installation.
 */
async function locateRenamedRepository(
  opts: GitHubAppProjectTokenMintOptions,
  owner: string,
  repo: string,
): Promise<string | undefined> {
  const token = await mintGitHubAppInstallationToken(opts, { permissions: { metadata: 'read' } });
  if (token === undefined) return undefined;
  const apiBaseUrl = (opts.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
  const res = await (opts.fetch ?? fetch)(
    `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'verity',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    },
  );
  await res.body?.cancel().catch(() => undefined);
  if (res.status !== 301 && res.status !== 307 && res.status !== 308) return undefined;
  const location = res.headers?.get('location');
  if (!location) return undefined;
  let target: URL;
  try {
    target = new URL(location, `${apiBaseUrl}/`);
  } catch {
    return undefined;
  }
  const match = /^\/repositories\/([1-9][0-9]{0,14})$/u.exec(
    target.pathname.slice(new URL(apiBaseUrl).pathname.replace(/\/+$/, '').length),
  );
  return target.origin === new URL(apiBaseUrl).origin &&
    match !== null &&
    Number.isSafeInteger(Number(match[1]))
    ? match[1]
    : undefined;
}

/**
 * Find the repository that replaced a deleted one under the same name. Verity
 * treats `owner/repo` as replaced only when the installation can no longer reach
 * `previousId` (404) AND the name itself answers 200 — not a redirect — with a
 * different ID and exactly the requested owner and name. A repository that still
 * exists under its old ID, or a name that redirects or is unreachable, is never
 * replaced. Uses a metadata-only installation token, for which a repository
 * removed from the installation also answers 404.
 */
async function locateReplacedRepository(
  opts: GitHubAppProjectTokenMintOptions,
  owner: string,
  repo: string,
  previousId: string,
): Promise<string | undefined> {
  const token = await mintGitHubAppInstallationToken(opts, { permissions: { metadata: 'read' } });
  if (token === undefined) return undefined;
  const apiBaseUrl = (opts.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
  const get = (path: string) =>
    (opts.fetch ?? fetch)(`${apiBaseUrl}${path}`, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'verity',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
  const previous = await get(`/repositories/${previousId}`);
  await previous.body?.cancel().catch(() => undefined);
  if (previous.status !== 404) return undefined;
  const current = await get(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
  if (current.status !== 200) {
    await current.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const payload = (await current.json()) as {
    id?: unknown;
    name?: unknown;
    owner?: { login?: unknown } | null;
  };
  const id = typeof payload.id === 'number' ? String(payload.id) : undefined;
  return id !== undefined &&
    /^[1-9][0-9]{0,14}$/u.test(id) &&
    id !== previousId &&
    typeof payload.name === 'string' &&
    payload.name.toLowerCase() === repo.toLowerCase() &&
    typeof payload.owner?.login === 'string' &&
    payload.owner.login.toLowerCase() === owner.toLowerCase()
    ? id
    : undefined;
}

/**
 * Mint short-lived GitHub App installation tokens directly inside Verity, each
 * scoped to the one target repository.
 *
 * With a {@link GitHubRepositoryIdentity}, the scope is GitHub's repository ID
 * (`repository_ids`) once it is known, so a rename on GitHub cannot break the
 * mint, and a known ID is never traded for a name: a repository the
 * installation lost stays refused even when another one takes over its name —
 * with one exception: when the installation can no longer reach the recorded ID
 * at all and the same owner/name now answers with a new ID, the repository was
 * deleted and recreated, and the new ID is adopted (see
 * {@link locateReplacedRepository}). Before the ID is known the scope is the name
 * (`repositories`), and the first token records the ID GitHub reports for it. A
 * name GitHub refuses is recovered only when GitHub itself redirects it to the
 * renamed repository.
 */
export function createGitHubAppProjectTokenMint(
  opts: GitHubAppProjectTokenMintOptions,
): GitHubProjectTokenMint {
  return async (project): Promise<string | undefined> => {
    // A project with no GitHub repository behind it has nothing to mint against,
    // and `mintGitHubAppInstallationToken` THROWS on any GitHub non-2xx — so an
    // unguarded caller (session spawn refreshes the project token before it
    // starts) would fail outright instead of degrading. This is the single choke
    // point for that: the provisioner's clone/fetch path, the worktree factory
    // and the token-refresh path all mint through here.
    if (
      project.kind === 'forgejo' ||
      project.kind === 'local' ||
      project.kind === 'control_plane' ||
      project.owner === LOCAL_PROJECT_OWNER
    )
      return undefined;
    const permissions = opts.permissions ? { permissions: opts.permissions } : {};
    const identity = opts.repositoryIdentity;
    const requested = { owner: project.owner.toLowerCase(), repo: project.repo.toLowerCase() };
    const record = async (
      reported: GitHubTokenRepository[],
      expectedId: string | undefined,
      redirected = false,
    ): Promise<void> => {
      const [repository] = reported;
      if (identity === undefined || reported.length !== 1 || repository === undefined) return;
      if (expectedId !== undefined && repository.id !== expectedId) return;
      const sameName = repository.owner === requested.owner && repository.repo === requested.repo;
      // By ID, an unchanged name needs no write. By name, a different reported name
      // is never a rename: GitHub resolves a bare name in the installation's own
      // account, which need not be the owner the project was stored under.
      if (expectedId !== undefined ? sameName : !sameName) return;
      try {
        await identity.reconcile({
          requestedOwner: requested.owner,
          requestedRepo: requested.repo,
          ...repository,
          ...(redirected ? { redirected: true } : {}),
        });
      } catch (error) {
        opts.onIdentityError?.(error);
      }
    };
    const mintById = async (id: string): Promise<string | undefined> => {
      // Once the ID is known the name is only consulted to recognise a deleted and
      // recreated repository. The installation token cannot tell deleted from
      // removed-from-installation (both 404), so a lost repository whose name a new
      // one took over is adopted too — an accepted risk within one owner account.
      if (!/^[1-9][0-9]{0,14}$/u.test(id)) throw new Error('invalid GitHub repository ID');
      let minted;
      try {
        minted = await requestGitHubAppInstallationToken(opts, {
          repository_ids: [Number(id)],
          ...permissions,
        });
      } catch (error) {
        if (!(error instanceof GitHubAppTokenMintError) || error.status !== 422) throw error;
        const replaced = await adoptReplacement(id);
        if (replaced !== undefined) return replaced;
        // Name the recorded ID: a bare 422 reads as "repository not in the
        // installation", which is wrong when the installation covers every repository.
        throw new GitHubRepositoryIdRefusedError(id, error);
      }
      if (minted !== undefined) await record(minted.repositories, id);
      return minted?.token;
    };
    const adoptReplacement = async (previousId: string): Promise<string | undefined> => {
      if (identity?.replaceDeleted === undefined) return undefined;
      const id = await locateReplacedRepository(
        opts,
        requested.owner,
        requested.repo,
        // Resolves undefined unless GitHub answers exactly 404 then 200; any other
        // status keeps the refusal. A network or metadata-mint failure throws.
        previousId,
      );
      if (id === undefined) return undefined;
      // Mint first: only a repository the installation can actually use is recorded.
      const minted = await requestGitHubAppInstallationToken(opts, {
        repository_ids: [Number(id)],
        ...permissions,
      }).catch((error: unknown) => {
        // Only "this repository cannot be minted" keeps the refusal; an outage
        // or credential failure surfaces as itself.
        if (error instanceof GitHubAppTokenMintError && error.status === 422) return undefined;
        throw error;
      });
      if (minted?.token === undefined) return undefined;
      // A store error propagates as itself rather than as a stale-ID refusal.
      const moved = await identity.replaceDeleted({ ...requested, previousId, id });
      // Nothing moved and no record holds the new ID (a record outside the store's
      // scope): nothing vouches for the new ID, so the refusal stands.
      if (moved.length === 0) {
        // A concurrent mint may have adopted the same replacement first.
        if ((await identity.lookup(requested.owner, requested.repo)) === id) return minted.token;
        opts.onIdentityError?.(
          new Error(
            `${requested.owner}/${requested.repo}: no record bound to GitHub repository ID ${previousId} was moved to ${id}`,
          ),
        );
        return undefined;
      }
      return minted.token;
    };
    // A record speaks for itself: `null` means that project is not bound yet and
    // learns its own ID by name. Only a caller holding bare coordinates (no field
    // at all) borrows the ID recorded for the repository stored under that name.
    const knownId =
      project.githubRepositoryId === undefined
        ? await identity?.lookup(requested.owner, requested.repo)
        : project.githubRepositoryId;
    if (knownId) return mintById(knownId);
    try {
      const minted = await requestGitHubAppInstallationToken(opts, {
        repositories: [project.repo],
        // Only include the subset when configured — an absent `permissions` key
        // keeps the full-installation-scope behaviour (and the existing wire shape).
        ...permissions,
      });
      if (minted !== undefined) await record(minted.repositories, undefined);
      return minted?.token;
    } catch (error) {
      // GitHub refuses a name the installation no longer has (HTTP 422). A rename
      // is the one case with a verifiable successor; anything else stays an error.
      if (!(error instanceof GitHubAppTokenMintError) || error.status !== 422) throw error;
      if (identity === undefined) throw error;
      const renamedId = await locateRenamedRepository(opts, requested.owner, requested.repo).catch(
        () => undefined,
      );
      if (renamedId === undefined) throw error;
      const minted = await requestGitHubAppInstallationToken(opts, {
        repository_ids: [Number(renamedId)],
        ...permissions,
      });
      if (minted !== undefined) await record(minted.repositories, renamedId, true);
      return minted?.token;
    }
  };
}

/**
 * Mint an installation-level token without a `repositories` filter. This is still
 * permission-bounded by GitHub's `permissions` subset and can access every
 * repository the App installation can access. Installation-wide repository
 * discovery uses this mint with metadata-only permission.
 */
export function createGitHubAppInstallationTokenMint(
  opts: GitHubAppProjectTokenMintOptions,
): GitHubInstallationTokenMint {
  return (): Promise<string | undefined> =>
    mintGitHubAppInstallationToken(opts, {
      ...(opts.permissions ? { permissions: opts.permissions } : {}),
    });
}

/**
 * Wrap a {@link GitHubProjectTokenMint} with a per-`owner/repo` TTL memo + single-flight
 * so repeated callers don't re-mint on every call. Release lookups and token
 * broker requests share one cached token per repository.
 *
 * Caches only a SUCCESSFUL (defined) token per key for `ttlMs` (default 50min, under the
 * 1h installation-token life). An undefined result — AND a thrown mint (the mint throws on
 * any GitHub non-2xx: a 422 when the requested permission subset exceeds the installation
 * grant, a transient 5xx, an expired/revoked key) — degrades to undefined and is NOT
 * cached, so the next call retries. The default callable swallows the throw to keep the
 * reuse consumers' documented "never throws" contract intact; `.strict` shares the same
 * cache and single-flight but propagates failures for turn preparation.
 *
 * Single-flight: concurrent callers for the SAME key share one in-flight mint rather than
 * each firing their own (no thundering herd at startup or a TTL boundary).
 *
 * NOT for actual provisioner / worktree fetches: those need a fresh token for the
 * server-side Git operation and keep using the raw {@link GitHubProjectTokenMint}.
 */
export function createCachedProjectTokenMint(
  mint: GitHubProjectTokenMint,
  opts: {
    ttlMs?: number | undefined;
    now?: (() => number) | undefined;
    authorityKey?: (() => Promise<string | undefined>) | undefined;
  } = {},
): CachedGitHubProjectTokenMint {
  const ttlMs = opts.ttlMs ?? 50 * 60_000;
  const now = opts.now ?? ((): number => Date.now());
  const cache = new Map<string, { token: string; at: number }>();
  const inflight = new Map<string, Promise<string | undefined>>();
  const get = async (
    project: Parameters<GitHubProjectTokenMint>[0],
    strict: boolean,
  ): Promise<string | undefined> => {
    if (project.kind === 'forgejo') return undefined;
    let authority: string | undefined;
    try {
      authority = opts.authorityKey === undefined ? '' : await opts.authorityKey();
    } catch (cause) {
      cache.clear();
      if (strict) throw cause;
      return undefined;
    }
    if (authority === undefined) {
      cache.clear();
      return undefined;
    }
    // The recorded repository ID is part of the scope: a token minted for one bound
    // repository is never handed to a caller of the same name bound to another.
    // `undefined` (bare coordinates, ID looked up) and `null` (an unbound project,
    // scoped by name) can resolve to different repositories, so they never share.
    const scope =
      project.githubRepositoryId === undefined ? '?' : (project.githubRepositoryId ?? '-');
    const key = `${authority}\0${project.owner}/${project.repo}\0${scope}`;
    const hit = cache.get(key);
    if (hit !== undefined && now() - hit.at < ttlMs) return Promise.resolve(hit.token);
    const existing = inflight.get(key);
    const pending =
      existing ??
      (async (): Promise<string | undefined> => {
        try {
          const token = await mint(project);
          if (token !== undefined) cache.set(key, { token, at: now() });
          return token;
        } finally {
          inflight.delete(key);
        }
      })();
    if (existing === undefined) inflight.set(key, pending);
    try {
      return await pending;
    } catch (cause) {
      if (strict) throw cause;
      return undefined; // never cached → the next call retries
    }
  };
  const cached = (project: Parameters<GitHubProjectTokenMint>[0]) => get(project, false);
  cached.strict = (project: Parameters<GitHubProjectTokenMint>[0]) => get(project, true);
  return cached;
}

export function createCachedInstallationTokenMint(
  mint: GitHubInstallationTokenMint,
  opts: {
    ttlMs?: number | undefined;
    now?: (() => number) | undefined;
    authorityKey?: (() => Promise<string | undefined>) | undefined;
  } = {},
): GitHubInstallationTokenMint {
  const ttlMs = opts.ttlMs ?? 50 * 60_000;
  const now = opts.now ?? ((): number => Date.now());
  let cache: { token: string; at: number; authority: string } | undefined;
  let inflight: { authority: string; promise: Promise<string | undefined> } | undefined;
  return async (): Promise<string | undefined> => {
    let authority: string | undefined;
    try {
      authority = opts.authorityKey === undefined ? '' : await opts.authorityKey();
    } catch {
      cache = undefined;
      return undefined;
    }
    if (authority === undefined) {
      cache = undefined;
      return undefined;
    }
    if (cache !== undefined && cache.authority === authority && now() - cache.at < ttlMs)
      return cache.token;
    if (inflight?.authority === authority) return inflight.promise;
    const promise = (async (): Promise<string | undefined> => {
      try {
        const token = await mint();
        if (token !== undefined) cache = { token, at: now(), authority };
        return token;
      } catch {
        return undefined;
      }
    })();
    inflight = { authority, promise };
    void promise.then(() => {
      if (inflight?.promise === promise) inflight = undefined;
    });
    return promise;
  };
}

/** Options for {@link validateGitHubAppCreds} — the same fetch/now/timeout seams as
 *  the mint so tests can inject a fake transport and clock. */
export interface GitHubAppValidateOptions {
  apiBaseUrl?: string | undefined;
  fetch?: HttpFetch | undefined;
  now?: (() => number) | undefined;
  timeoutMs?: number | undefined;
}

/**
 * Live "do these GitHub-App credentials actually work" check: sign an App JWT with
 * the given PEM and mint an INSTALLATION-level access token with the required
 * App permissions. A `201` with a non-empty token proves the App id +
 * PEM + installation id all line up on GitHub's side AND that the installation
 * has approved the permissions Verity will request for project/session tokens.
 *
 * Security contract (load-bearing — the whole point of running this server-side):
 * this function NEVER returns, throws, or logs the minted token, the signing JWT,
 * or the PEM. On failure it maps to a FIXED, redacted message keyed on the HTTP
 * status (or a generic transport message) — GitHub error bodies are NOT surfaced
 * because a malformed-JWT 401 body can echo the JWT back. The only value it lifts
 * out of the success body is the installation's account `login`, a public handle.
 */
export async function validateGitHubAppCreds(
  creds: GitHubAppCreds,
  opts: GitHubAppValidateOptions = {},
): Promise<GitHubAppValidateResult> {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? ((): number => Date.now());
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const apiBaseUrl = opts.apiBaseUrl ?? 'https://api.github.com';

  let jwt: string;
  try {
    // A bad PEM (not a private key) throws here — surface a fixed message, never
    // the underlying crypto error (which can quote key material).
    jwt = createGitHubAppJwt(creds.appId, creds.privateKey, now());
  } catch {
    return { ok: false, error: 'invalid private key' };
  }

  let res;
  try {
    res = await doFetch(tokenEndpoint(apiBaseUrl, creds.installationId), {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${jwt}`,
        'Content-Type': 'application/json',
        'User-Agent': 'verity',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      // No `repositories` → an installation-level token (validation only; never
      // persisted or returned). Request the full App permission subset Verity
      // needs so existing Apps missing a newly-required grant fail validation
      // before provisioning/session/task token refresh starts failing later.
      body: JSON.stringify({ permissions: PROJECT_GITHUB_TOKEN_PERMISSIONS }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    // Network / timeout / abort — never includes credentials.
    return { ok: false, error: 'could not reach GitHub' };
  }

  if (!res.ok) {
    // Map status → fixed message. Deliberately does NOT read `res.json()`/`text()`
    // (the body can echo the JWT). 401/403 = bad App id / PEM mismatch; 404 =
    // wrong installation id; 422 = requested permissions exceed the installation
    // grant and the App needs a permissions update; other = generic upstream
    // failure.
    const error =
      res.status === 401 || res.status === 403
        ? 'GitHub rejected the App credentials (check the App ID and private key)'
        : res.status === 404
          ? 'installation not found (check the Installation ID)'
          : res.status === 422
            ? 'GitHub App is missing required permissions (approve Contents, Pull requests, Checks, Actions, Workflows, and Issues)'
            : `GitHub returned an unexpected status (${String(res.status)})`;
    return { ok: false, error };
  }

  const body = (await res.json()) as GitHubInstallationTokenResponse;
  if (typeof body.token !== 'string' || body.token.length === 0) {
    return { ok: false, error: 'GitHub did not return a token' };
  }
  const login = body.account?.login;
  return {
    ok: true,
    commitStatusPermission: await checkCommitStatusPermission(
      doFetch,
      apiBaseUrl,
      jwt,
      creds.installationId,
      timeoutMs,
    ),
    ...(typeof login === 'string' && login.length > 0 ? { accountLogin: login } : {}),
  };
}

/** The account a GitHub App installation belongs to (`GET /app/installations/:id`
 *  → `account`). `id`+`login`+`type` are the public identity fields we derive the
 *  git committer identity from. */
interface GitHubInstallationAccount {
  login?: unknown;
  id?: unknown;
  type?: unknown;
}
interface GitHubInstallationResponse {
  account?: GitHubInstallationAccount | null;
}

function installationEndpoint(apiBaseUrl: string, installationId: string): string {
  return `${apiBaseUrl.replace(/\/+$/, '')}/app/installations/${encodeURIComponent(
    installationId,
  )}`;
}

/** Resolved git committer identity for the App's installation account. `name` is
 *  the account login; `email` is GitHub's canonical no-reply address for that
 *  account (`<id>+<login>@users.noreply.github.com`), which is always a verified
 *  email of the account — so commits carrying it verify against a signing key
 *  registered on that same account. */
export interface GitHubAppIdentityResult {
  ok: boolean;
  name?: string;
  email?: string;
  /** Redacted failure reason on `ok === false`. Fixed messages only. */
  error?: string;
}

/**
 * Derive the git committer identity (name + email) from a GitHub App's
 * installation — so `VERITY_GIT_USER_NAME`/`VERITY_GIT_USER_EMAIL` need not be
 * configured. Signs an App JWT and reads `GET /app/installations/:id` for the
 * account the App is installed on.
 *
 * Only a **user** installation yields a signing identity: SSH signing keys are
 * registered on user accounts, so a commit must carry a user's (no-reply) email
 * to verify. An **organization** installation has no signing-key slot, so it is
 * rejected with a clear error rather than producing an un-verifiable identity.
 *
 * Security contract mirrors {@link validateGitHubAppCreds}: never returns/throws/
 * logs the JWT or PEM; failures map to fixed, status-keyed messages and never
 * echo a GitHub error body. The only values lifted from a success body are the
 * account's public `login`/`id`/`type`.
 */
export async function resolveGitHubAppIdentity(
  creds: GitHubAppCreds,
  opts: GitHubAppValidateOptions = {},
): Promise<GitHubAppIdentityResult> {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? ((): number => Date.now());
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const apiBaseUrl = opts.apiBaseUrl ?? 'https://api.github.com';

  let jwt: string;
  try {
    jwt = createGitHubAppJwt(creds.appId, creds.privateKey, now());
  } catch {
    return { ok: false, error: 'invalid private key' };
  }

  let res;
  try {
    res = await doFetch(installationEndpoint(apiBaseUrl, creds.installationId), {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${jwt}`,
        'User-Agent': 'verity',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, error: 'could not reach GitHub' };
  }

  if (!res.ok) {
    const error =
      res.status === 401 || res.status === 403
        ? 'GitHub rejected the App credentials (check the App ID and private key)'
        : res.status === 404
          ? 'installation not found (check the Installation ID)'
          : `GitHub returned an unexpected status (${String(res.status)})`;
    return { ok: false, error };
  }

  const body = (await res.json()) as GitHubInstallationResponse;
  const login = body.account?.login;
  const id = body.account?.id;
  const type = body.account?.type;
  if (typeof login !== 'string' || login.length === 0 || typeof id !== 'number') {
    return { ok: false, error: 'GitHub did not return the installation account' };
  }
  if (type !== 'User') {
    return {
      ok: false,
      error:
        'the GitHub App is installed on an organization; commit-signing identity can only ' +
        'be derived from a user installation (SSH signing keys belong to user accounts)',
    };
  }
  return {
    ok: true,
    name: login,
    email: `${String(id)}+${login}@users.noreply.github.com`,
  };
}

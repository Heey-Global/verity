import { parseProviderTurnPlaceholder } from './provider-connection-placeholder.js';
import type { CodexGatewayCredential } from './codex-credential-authority.js';

export const CODEX_EGRESS_ORIGIN = 'https://chatgpt.com';
/** The sandbox's bearer, optionally naming one account (`provider-connection-placeholder`). */
export const CODEX_EGRESS_PLACEHOLDER = 'verity-codex-gateway-placeholder-v1';
const CODEX_ACTOR_PLACEHOLDER = 'verity-codex-gateway-placeholder-v1';

const ROUTES = new Map<string, { method: string; upstreamPath: string }>([
  ['/codex/models', { method: 'GET', upstreamPath: '/backend-api/codex/models' }],
  ['/codex/responses', { method: 'POST', upstreamPath: '/backend-api/codex/responses' }],
  ['/codex/alpha/search', { method: 'POST', upstreamPath: '/backend-api/codex/alpha/search' }],
  [
    '/codex/images/generations',
    { method: 'POST', upstreamPath: '/backend-api/codex/images/generations' },
  ],
  ['/codex/images/edits', { method: 'POST', upstreamPath: '/backend-api/codex/images/edits' }],
]);

const FORBIDDEN_CREDENTIAL_HEADERS = new Set([
  'chatgpt-account-id',
  'cookie',
  'openai-organization',
  'openai-project',
  'proxy-authorization',
  'x-api-key',
]);

export class CodexEgressPolicyError extends Error {}

export interface ValidatedCodexEgress {
  method: string;
  url: URL;
  headers: Headers;
  redirect: 'manual';
  /** The account the sandbox's bearer names; absent for its person's default. */
  connectionId?: string;
  turnBadge?: string;
}

/** Validate every sandbox-controlled field before resolving the real OAuth credential. */
export function validateCodexEgress(input: {
  method: string;
  url: URL;
  headers: Record<string, string>;
}): ValidatedCodexEgress {
  if (input.url.origin !== CODEX_EGRESS_ORIGIN || input.url.username || input.url.password) {
    throw new CodexEgressPolicyError('Codex egress origin is not allowed');
  }
  if (input.url.search !== '' || input.url.hash !== '') {
    throw new CodexEgressPolicyError('Codex egress query and fragment are not allowed');
  }
  const route = ROUTES.get(input.url.pathname);
  if (route === undefined || input.method !== route.method) {
    throw new CodexEgressPolicyError('Codex egress route is not allowed');
  }
  const headers = new Headers();
  let placeholder: { connectionId?: string; turnBadge?: string } | undefined;
  for (const [rawName, value] of Object.entries(input.headers)) {
    const name = rawName.toLowerCase();
    if (/[\r\n]/u.test(value)) throw new CodexEgressPolicyError('Codex egress header is invalid');
    if (name === 'authorization') {
      placeholder = value.startsWith('Bearer ')
        ? parseProviderTurnPlaceholder(CODEX_EGRESS_PLACEHOLDER, value.slice('Bearer '.length))
        : undefined;
      if (placeholder === undefined) {
        throw new CodexEgressPolicyError('Codex egress placeholder credential is invalid');
      }
      continue;
    }
    // Codex uses this fixed marker to expose its subscription-backed image tool to a
    // custom provider. It is capability metadata, not an upstream credential: the
    // gateway authenticates with the server-held subscription below.
    if (name === 'x-openai-actor-authorization') {
      if (value !== CODEX_ACTOR_PLACEHOLDER) {
        throw new CodexEgressPolicyError('Codex egress actor placeholder is invalid');
      }
      continue;
    }
    if (FORBIDDEN_CREDENTIAL_HEADERS.has(name)) {
      throw new CodexEgressPolicyError('Codex egress credential header is not allowed');
    }
    headers.set(name, value);
  }
  if (placeholder === undefined) {
    throw new CodexEgressPolicyError('Codex egress placeholder credential is missing');
  }
  return {
    method: input.method,
    url: new URL(route.upstreamPath, CODEX_EGRESS_ORIGIN),
    headers,
    redirect: 'manual',
    ...placeholder,
  };
}

export function injectCodexEgressCredential(
  request: ValidatedCodexEgress,
  credential: CodexGatewayCredential,
): ValidatedCodexEgress {
  if (
    credential.accessToken.length === 0 ||
    credential.accountId.length === 0 ||
    /[\r\n]/u.test(credential.accessToken) ||
    /[\r\n]/u.test(credential.accountId)
  ) {
    throw new CodexEgressPolicyError('Codex egress credential is invalid');
  }
  const headers = new Headers(request.headers);
  headers.set('authorization', `Bearer ${credential.accessToken}`);
  headers.set('chatgpt-account-id', credential.accountId);
  return { ...request, headers };
}

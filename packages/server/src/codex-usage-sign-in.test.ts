import { CodexSignInUnusableError } from '@verity/vault';
import { expect, it } from 'vitest';

import type { FetchLike } from './claudeUsage.js';
import { createCodexUsageService, type CodexUsageCredential } from './codexUsage.js';

// What a Codex usage reading says about the account's sign-in (ADR 0023 §3a).
// Only a refused sign-in or token marks it expired: a rate limit or an outage
// marking it would tell an administrator to sign in an account that works.

const CREDENTIAL: CodexUsageCredential = { accessToken: 'codex-token', accountId: 'acct-1' };
const STARTED = 1_781_000_000_000;
const BODY = {
  rate_limits: { primary: { used_percent: 10, window_minutes: 300, resets_at: 1_781_002_000 } },
};

async function observed(
  respond: () => Promise<{ ok: boolean; status: number; body?: unknown }>,
  credential: () => Promise<CodexUsageCredential | undefined> = () => Promise.resolve(CREDENTIAL),
) {
  const heard: Array<[string, number]> = [];
  const fetch: FetchLike = async () => {
    const { ok, status, body } = await respond();
    return { ok, status, json: () => Promise.resolve(body) };
  };
  const service = createCodexUsageService({
    credentialProvider: credential,
    fetch,
    now: () => STARTED,
    onSignIn: (state, at) => heard.push([state, at.getTime()]),
  });
  await service.getLimits();
  return heard;
}

it('reports a reading as a working sign-in, from when the attempt started', async () => {
  expect(await observed(async () => ({ ok: true, status: 200, body: BODY }))).toEqual([
    ['ok', STARTED],
  ]);
});

it('reports a rejected token as an expired sign-in', async () => {
  for (const status of [401, 403])
    expect(await observed(async () => ({ ok: false, status }))).toEqual([['expired', STARTED]]);
});

it('reports a sign-in the gateway refused as expired', async () => {
  expect(
    await observed(
      async () => ({ ok: true, status: 200, body: BODY }),
      () => Promise.reject(new CodexSignInUnusableError()),
    ),
  ).toEqual([['expired', STARTED]]);
});

it('says nothing on a rate limit, a server error or a network failure', async () => {
  expect(await observed(async () => ({ ok: false, status: 429 }))).toEqual([]);
  expect(await observed(async () => ({ ok: false, status: 503 }))).toEqual([]);
  expect(await observed(() => Promise.reject(new Error('network down')))).toEqual([]);
});

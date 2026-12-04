import { CodexSignInUnusableError } from '@verity/vault';
import { expect, it } from 'vitest';

import type { FetchLike } from './claudeUsage.js';
import {
  CODEX_SIGN_IN_REFUSALS,
  createCodexUsageService,
  type CodexUsageCredential,
} from './codexUsage.js';

// What a Codex usage reading says about the account's sign-in (ADR 0023 §3a).
// Only a refused sign-in or token marks it expired: a rate limit, an outage or
// a single stray rejection marking it would tell an administrator to sign in
// an account that works.

const CREDENTIAL: CodexUsageCredential = { accessToken: 'codex-token', accountId: 'acct-1' };
const STARTED = 1_781_000_000_000;
const STEP = 60_000;
const BODY = {
  rate_limits: { primary: { used_percent: 10, window_minutes: 300, resets_at: 1_781_002_000 } },
};
type Answer = { ok: boolean; status: number; body?: unknown };

/** Runs one attempt per answer, far enough apart to pass any backoff. */
async function observed(
  answers: Array<() => Promise<Answer>>,
  credential: () => Promise<CodexUsageCredential | undefined> = () => Promise.resolve(CREDENTIAL),
) {
  const heard: Array<[string, number]> = [];
  let clock = STARTED;
  let attempt = 0;
  const fetch: FetchLike = async () => {
    const { ok, status, body } = await answers[attempt]!();
    return { ok, status, json: () => Promise.resolve(body) };
  };
  const service = createCodexUsageService({
    credentialProvider: credential,
    fetch,
    now: () => clock,
    ttlMs: 1_000,
    minRetryMs: 1_000,
    maxBackoffMs: 2_000,
    onSignIn: (state, at) => heard.push([state, at.getTime()]),
  });
  for (attempt = 0; attempt < answers.length; attempt += 1) {
    await service.getLimits();
    clock += STEP;
  }
  return heard;
}

const answer = (status: number) => async (): Promise<Answer> =>
  status === 200 ? { ok: true, status, body: BODY } : { ok: false, status };

it('reports a reading as a working sign-in, from when the attempt started', async () => {
  expect(await observed([answer(200)])).toEqual([['ok', STARTED]]);
});

it('reports a token rejected on consecutive attempts as an expired sign-in', async () => {
  expect(CODEX_SIGN_IN_REFUSALS).toBe(2);
  expect(await observed([answer(401), answer(401)])).toEqual([['expired', STARTED + STEP]]);
});

// A single rejection between readings is an edge challenge or a token about to
// be refreshed, not a refused sign-in.
it('ignores a single rejection between good readings', async () => {
  expect(await observed([answer(401), answer(200), answer(401), answer(200)])).toEqual([
    ['ok', STARTED + STEP],
    ['ok', STARTED + 3 * STEP],
  ]);
});

// Attempts that say nothing in between still break the run: two 401s hours
// apart, with an outage between, are not a refusal.
it('counts only 401s on consecutive attempts', async () => {
  const down = () => Promise.reject(new Error('network down'));
  expect(await observed([answer(401), answer(503), answer(401)])).toEqual([]);
  expect(await observed([answer(401), answer(403), answer(401)])).toEqual([]);
  expect(await observed([answer(401), down, answer(401)])).toEqual([]);
  expect(await observed([answer(401), answer(503), answer(401), answer(401)])).toEqual([
    ['expired', STARTED + 3 * STEP],
  ]);
});

it('reports a sign-in the gateway refused as expired at once', async () => {
  expect(
    await observed([answer(200)], () => Promise.reject(new CodexSignInUnusableError())),
  ).toEqual([['expired', STARTED]]);
});

// ChatGPT also answers 403 to edge challenges and plan refusals, which can
// persist while the sign-in itself works.
it('says nothing on a 403, a rate limit, a server error or a network failure', async () => {
  expect(await observed([answer(403), answer(403), answer(403)])).toEqual([]);
  expect(await observed([answer(429), answer(429)])).toEqual([]);
  expect(await observed([answer(503), answer(503)])).toEqual([]);
  const down = () => Promise.reject(new Error('network down'));
  expect(await observed([down, down])).toEqual([]);
});

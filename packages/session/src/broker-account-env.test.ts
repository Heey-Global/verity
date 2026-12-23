import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

// The spawn broker builds every agent's environment in `childEnvironment`. A
// turn on one of its person's other accounts (ADR 0023 §3a) names that account
// in the placeholder the agent gateway reads; the bare placeholder serves the
// default account.
const modulePath = '../../../features/verity-sandbox-toolkit/src/spawn-broker/request.mjs';
const load = async () =>
  (await import(modulePath)) as {
    childEnvironment: (
      command: string,
      source: NodeJS.ProcessEnv,
      sessionEnv?: Record<string, string>,
      capability?: string,
    ) => Record<string, string | undefined>;
  };

const ACCOUNT = '0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e';
const source = { VERITY_CLAUDE_CONNECTOR_URL: 'http://127.0.0.1:9443', PATH: '/usr/bin' };

describe('agent account placeholder', () => {
  it("names the turn's account in the agent's placeholder", async () => {
    const { childEnvironment } = await load();
    expect(
      childEnvironment('claude-agent-acp', source, { VERITY_SESSION_ACCOUNT: ACCOUNT })
        .CLAUDE_CODE_OAUTH_TOKEN,
    ).toBe(`verity-claude-egress-placeholder-v1.${ACCOUNT}`);
    expect(
      childEnvironment('codex-acp', source, { VERITY_SESSION_ACCOUNT: ACCOUNT })
        .VERITY_CODEX_PLACEHOLDER,
    ).toBe(`verity-codex-gateway-placeholder-v1.${ACCOUNT}`);
    expect(childEnvironment('claude-agent-acp', source).CLAUDE_CODE_OAUTH_TOKEN).toBe(
      'verity-claude-egress-placeholder-v1',
    );
  });

  // The id becomes part of a bearer, so only its exact shape passes — and a
  // malformed one never falls back to the default account the turn did not choose.
  it.each(['not-an-id', ACCOUNT.toUpperCase(), `${ACCOUNT}.x`])(
    'refuses a malformed account rather than using the default: %s',
    async (account) => {
      const { childEnvironment } = await load();
      expect(() =>
        childEnvironment('claude-agent-acp', source, { VERITY_SESSION_ACCOUNT: account }),
      ).toThrow('invalid agent session account');
    },
  );
});

describe('Control account placeholder', () => {
  const control = {
    ...source,
    VERITY_CONTROL_MEMORY_URL: 'http://verity/internal/control-plane/memory',
  };
  const capability = 'A'.repeat(43);
  const proof = createHash('sha256')
    .update(`verity.opencode-turn.v1\0${capability}`)
    .digest('base64url');

  const claudePlaceholder = 'verity-claude-egress-placeholder-v1';
  const codexPlaceholder = 'verity-codex-gateway-placeholder-v1';
  it.each([
    ['claude-agent-acp', 'CLAUDE_CODE_OAUTH_TOKEN', claudePlaceholder],
    ['codex-acp', 'VERITY_CODEX_PLACEHOLDER', codexPlaceholder],
  ])(
    'binds %s credentials, including the instance account, to the turn',
    async (command, key, base) => {
      const { childEnvironment } = await load();
      expect(
        childEnvironment(command, control, { VERITY_SESSION_ACCOUNT: ACCOUNT }, capability)[key],
      ).toBe(`${base}.${ACCOUNT}.${proof}`);
      expect(childEnvironment(command, control, undefined, capability)[key]).toBe(
        `${base}.instance.${proof}`,
      );
      expect(() => childEnvironment(command, control)).toThrow(
        'Control model access requires a turn capability',
      );
    },
  );
});

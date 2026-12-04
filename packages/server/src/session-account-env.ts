import { CLAUDE_EGRESS_PLACEHOLDER } from './claude-egress-policy.js';
import { CODEX_EGRESS_PLACEHOLDER } from './codex-egress-policy.js';
import { connectionPlaceholder } from './provider-connection-placeholder.js';

/**
 * The environment that runs a turn on `connectionId`: the agent's placeholders
 * naming it, and `VERITY_SESSION_ACCOUNT` for the in-Sandbox runner, which
 * builds the same placeholders itself. Empty for the default account, so such a
 * turn reaches every Sandbox exactly as before accounts existed.
 */
export function sessionAccountEnv(
  connectionId: string | undefined,
  agent: { claude: boolean; codex: boolean },
): Record<string, string> {
  if (connectionId === undefined) return {};
  return {
    VERITY_SESSION_ACCOUNT: connectionId,
    ...(agent.claude
      ? { CLAUDE_CODE_OAUTH_TOKEN: connectionPlaceholder(CLAUDE_EGRESS_PLACEHOLDER, connectionId) }
      : {}),
    ...(agent.codex
      ? { VERITY_CODEX_PLACEHOLDER: connectionPlaceholder(CODEX_EGRESS_PLACEHOLDER, connectionId) }
      : {}),
  };
}

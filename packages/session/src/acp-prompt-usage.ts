import type * as acp from '@agentclientprotocol/sdk/unstable';
import type { Usage } from '@verity/events';

export const ZERO_USAGE: Usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
};

/**
 * Per-turn token counts an Agent attaches to its `session/prompt` result.
 *
 * ACP SDK 2.16 removed this unstable field from `PromptResponse` in favour of `token_usage`
 * session updates, which an Agent sends only to a Client that advertises
 * `session.tokenUsage`. The pinned Agents still report usage here, and the SDK does not
 * validate prompt results, so the field reaches Verity unchanged and is read from the wire.
 */
interface PromptResultUsage {
  readonly inputTokens?: number | null;
  readonly outputTokens?: number | null;
  readonly cachedReadTokens?: number | null;
  readonly cachedWriteTokens?: number | null;
}

/** The token usage a `session/prompt` result reports, or zero when it reports none. */
export function promptUsage(result: acp.PromptResponse): Usage {
  const value = (result as { readonly usage?: PromptResultUsage | null }).usage;
  if (value === null || value === undefined) return ZERO_USAGE;
  return {
    inputTokens: value.inputTokens ?? 0,
    outputTokens: value.outputTokens ?? 0,
    cacheReadTokens: value.cachedReadTokens ?? 0,
    cacheCreationTokens: value.cachedWriteTokens ?? 0,
  };
}

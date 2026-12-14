import type { VeritySettingsRecord } from '@verity/store';
import { connectionPlaceholder, OPENCODE_EGRESS_PLACEHOLDER } from '@verity/vault';
import type { OpenCodeProvider } from './opencode-access.js';
import { selectedOpenCodeModels } from './opencode-model-selection.js';

/** Build the complete OpenCode provider configuration from server-owned settings.
 * The generated file is read-only in sandboxes; its API key never comes from an
 * environment variable or a deployment-managed shared volume. */
export const OPENCODE_KNOWLEDGE_READ_PERMISSION = {
  read: { '/knowledge/**': 'allow' },
  external_directory: { '/knowledge/**': 'allow' },
} as const;

export type OpenCodeConfigProvider = Pick<OpenCodeProvider, 'id' | 'baseUrl' | 'models'>;

export function openCodeSettingsConfig(
  settings: VeritySettingsRecord | undefined,
  connectorPort = 47_821,
  accounts: readonly OpenCodeConfigProvider[] = [],
  legacyFallback = false,
): string | undefined {
  const makeProvider = (models: readonly string[], connectionId?: string) => ({
    npm: '@opencode/ai/providers/openai-compatible',
    name: 'OpenAI-compatible',
    options: {
      baseURL: `http://127.0.0.1:${String(connectorPort)}/opencode`,
      apiKey: connectionPlaceholder(OPENCODE_EGRESS_PLACEHOLDER, connectionId),
    },
    models: Object.fromEntries(models.map((model) => [model, { name: model }])),
  });
  const provider: Record<string, ReturnType<typeof makeProvider>> = {};
  const models = selectedOpenCodeModels(settings);
  if (settings?.opencodeBaseUrl?.trim() && settings.opencodeApiKey?.trim() && models.length > 0) {
    provider.verity = makeProvider(models);
  }
  const defaultAccount = accounts[0];
  for (const account of accounts) {
    const models = (account.models ?? '').split('\n').filter(Boolean);
    if (!account.baseUrl?.trim() || models.length === 0) continue;
    provider[`verity-${account.id}`] = makeProvider(models, account.id);
    if (legacyFallback && account === defaultAccount)
      provider.verity ??= makeProvider(models, account.id);
  }
  if (Object.keys(provider).length === 0) return undefined;
  return JSON.stringify(
    {
      $schema: 'https://opencode.ai/config.json',
      autoupdate: false,
      permission: OPENCODE_KNOWLEDGE_READ_PERMISSION,
      provider,
    },
    null,
    2,
  );
}

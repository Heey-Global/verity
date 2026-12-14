import { selectedOpenCodeModels } from '@verity/events';

/**
 * The models an OpenCode account offers: its discovered catalog without the ones
 * switched off. Without exclusions the stored catalog passes through unchanged,
 * so accounts that never chose keep exactly what they had.
 */
export function enabledOpenCodeModels(
  models: string | null,
  disabled: string | null,
): string | null {
  if (models === null || disabled === null || disabled.trim() === '') return models;
  return selectedOpenCodeModels({
    opencodeModels: models,
    opencodeDisabledModels: disabled,
  }).join('\n');
}

/** Store a choice as the newline list the catalog uses; nothing switched off is null. */
export function disabledModelsValue(disabled: readonly string[]): string | null {
  const unique = [...new Set(disabled.map((model) => model.trim()).filter(Boolean))].sort();
  return unique.length === 0 ? null : unique.join('\n');
}

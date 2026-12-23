/** Explicit metadata prevents model-owned patch/code-mode tools from bypassing feature switches. */
export function restrictedCodexModelCatalog(model) {
  if (
    typeof model !== 'string' ||
    !/^codex\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model) ||
    model === 'codex/default'
  )
    throw new Error('Native tool isolation requires a concrete Codex model');
  const slug = model.slice('codex/'.length);
  return {
    models: [
      {
        slug,
        display_name: slug,
        description: 'Verity tool isolation',
        base_instructions:
          'You are Verity. Complete the supplied assignment using only the provided Verity tools.',
        default_reasoning_level: 'medium',
        supported_reasoning_levels: ['minimal', 'low', 'medium', 'high', 'xhigh'].map((effort) => ({
          effort,
          description: effort,
        })),
        shell_type: 'disabled',
        visibility: 'list',
        supported_in_api: true,
        priority: 0,
        support_verbosity: false,
        apply_patch_tool_type: null,
        truncation_policy: { mode: 'bytes', limit: 10000 },
        experimental_supported_tools: [],
        tool_mode: null,
        input_modalities: ['text'],
        node_repl_disabled: true,
        include_skills_usage_instructions: false,
        include_plugin_usage_instructions: false,
        include_apps_usage_instructions: false,
      },
    ],
  };
}

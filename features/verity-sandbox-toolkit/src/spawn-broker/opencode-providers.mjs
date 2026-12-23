import { controlProviderPlaceholder, providerTurnBadge } from './request.mjs';

export function openCodeProviderNames(config) {
  return Object.keys(config?.provider ?? {}).filter(
    (name) =>
      name === 'verity' || /^verity-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(name),
  );
}

export function selectControlOpenCodeProvider(request, env) {
  if (env?.VERITY_CONTROL_MEMORY_URL === undefined) return undefined;
  const model = request.sessionEnv?.VERITY_SESSION_MODEL;
  if (typeof model !== 'string' || !model.startsWith('verity-')) return undefined;
  const selected = /^verity-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/(.+)$/u.exec(model);
  if (selected === null) throw new Error('Invalid Control OpenCode model');
  return { account: selected[1], model: selected[2] };
}

export function openCodeTurnProviders(config, request, env) {
  const placeholder = 'verity-opencode-gateway-placeholder-v1';
  if (env?.VERITY_CONTROL_MEMORY_URL !== undefined) {
    const selection = selectControlOpenCodeProvider(request, env);
    const account = selection?.account;
    const provider = account === undefined ? 'verity' : `verity-${account}`;
    return selection !== undefined || openCodeProviderNames(config).includes(provider)
      ? new Map([
          [provider, controlProviderPlaceholder(placeholder, account, request.turnCapability)],
        ])
      : new Map();
  }
  const names = openCodeProviderNames(config);
  const scoped = new Map(
    names
      .filter((name) => name !== 'verity')
      .map((name) => [name, `${placeholder}.${name.slice('verity-'.length)}`]),
  );
  const scopedKeys = new Set(scoped.values());
  const providers = new Map();
  const turnBadge = providerTurnBadge(request.turnCapability);
  for (const name of names) {
    const key = name === 'verity' ? config.provider.verity?.options?.apiKey : scoped.get(name);
    if (typeof key === 'string' && key.startsWith(`${placeholder}.`)) {
      if (turnBadge !== undefined && scopedKeys.has(key))
        providers.set(name, `${key}.${turnBadge}`);
    } else if (name === 'verity') {
      providers.set(name, placeholder);
    }
  }
  return providers;
}

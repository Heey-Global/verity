import { accountDisplayName, type ProviderConnection } from '@verity/mobile';

/** Name model choices without exposing an upstream address or API key. */
export function openCodeConnectionLabels(connections: readonly ProviderConnection[]) {
  const accounts = connections
    .filter(({ provider }) => provider === 'opencode')
    .map((connection) => ({ connection, name: accountDisplayName(connection, 'OpenCode', false) }));
  return accounts.map(({ connection, name }) => {
    const matching = accounts.filter((entry) => entry.name === name);
    const duplicate = matching.length > 1;
    const distinction = duplicate
      ? ` (${matching.findIndex((entry) => entry.connection === connection) + 1})`
      : '';
    const kind =
      connection.id === undefined ? 'Instance' : connection.managed ? 'Managed' : 'Personal';
    return {
      prefix: connection.id === undefined ? 'verity/' : `verity-${connection.id}/`,
      name: `${name}${distinction}`,
      label: `${name}${distinction} · ${kind}`,
      isDefault: connection.isDefault,
    };
  });
}

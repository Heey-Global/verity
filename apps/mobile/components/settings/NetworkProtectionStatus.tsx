import type { ProjectEgressPolicy } from '@verity/mobile';

import { Row, StatusDot, Text } from '../ui';
import { SettingsGroup, SettingsListPanel } from './SettingsChrome';

/** What this project's sandbox can reach right now, above the rules that change it. */
export function NetworkProtectionStatus({ policy }: { policy: ProjectEgressPolicy }) {
  // The full protection covers the internet as well, so its own status says everything.
  const fenced = policy.protection === 'on' || policy.sandboxProtection === 'protected';
  if (policy.localNetwork !== undefined && !fenced) {
    const enforced = policy.localNetwork === 'enforced';
    return (
      <SettingsGroup title="Protection">
        <SettingsListPanel>
          <Row
            title="Local network"
            subtitle={
              enforced
                ? 'Your network, VPN and this server’s host'
                : 'The block could not be set up on this server'
            }
            leading={{ icon: 'server' }}
            trailing={
              <StatusDot
                intent={enforced ? 'ready' : 'needsSetup'}
                label={enforced ? 'Needs approval' : 'Open'}
              />
            }
            wrap
          />
          <Row
            title="Internet"
            leading={{ icon: 'globe' }}
            trailing={
              // Open is a statement about the running sandbox, never a guess about it.
              <StatusDot
                intent={policy.sandboxProtection === 'open' ? 'optional' : 'unknown'}
                label={
                  policy.sandboxProtection === 'open'
                    ? 'Open'
                    : policy.sandboxProtection === 'stopped'
                      ? 'Stopped'
                      : 'Unknown'
                }
              />
            }
          />
        </SettingsListPanel>
        <Text variant="subtitle" tone={enforced ? 'muted' : 'attention'}>
          {enforced
            ? 'Sessions in this project reach only the local devices and ports allowed here.'
            : 'Sessions can reach every device on your local network. The rules below have no effect until the block is set up.'}
        </Text>
      </SettingsGroup>
    );
  }
  if (!policy.protection && !policy.sandboxProtection) return null;
  return (
    <SettingsGroup title="Protection">
      <SettingsListPanel>
        {policy.protection ? (
          <Row
            title="Server protection"
            subtitle="Applies to the next sandbox generation"
            leading={{ icon: 'server' }}
            trailing={
              <StatusDot
                intent={
                  policy.protection === 'on'
                    ? 'ready'
                    : policy.protection === 'off'
                      ? 'optional'
                      : 'needsSetup'
                }
                label={{ on: 'On', off: 'Off', unavailable: 'Unavailable' }[policy.protection]}
              />
            }
          />
        ) : null}
        {policy.sandboxProtection ? (
          <Row
            title="Running sandbox"
            leading={{ icon: 'box' }}
            trailing={
              <StatusDot
                intent={policy.sandboxProtection === 'protected' ? 'ready' : 'optional'}
                label={
                  {
                    protected: 'Protected',
                    open: 'Open network',
                    stopped: 'Stopped',
                    unknown: 'Unknown',
                  }[policy.sandboxProtection]
                }
              />
            }
          />
        ) : null}
      </SettingsListPanel>
      <Text variant="subtitle" tone="muted">
        Sessions in this project reach only the hosts and ports allowed here.
      </Text>
    </SettingsGroup>
  );
}

import type { ReactNode } from 'react';

import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, Row, ToggleRow } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

/**
 * Project settings › Secrets with the emergency stop (PR #3470), the decoy Verity set
 * up itself in the list, and the Advanced group whose only control turns it off.
 */
export function SecretsWithCanary({
  canary = true,
  browser = false,
  shared = true,
  sheet,
}: {
  canary?: boolean;
  browser?: boolean;
  /** Without the shared group the page fits, so the Advanced group is in view. */
  shared?: boolean;
  sheet?: ReactNode;
}) {
  return (
    <SettingsScaffold
      title="Secrets"
      detail
      state={{ error: undefined, saving: false }}
      footer={<Button label="Add secret" icon="plus" onPress={ignore} fullWidth />}
    >
      <SettingsGroup
        title="Stored in Verity"
        description="Agents write the name. They never see the value."
      >
        <SettingsListPanel>
          <SettingsNavRow
            icon="key"
            title="STRIPE_SECRET_KEY"
            subtitle="Everyone who can work with code"
            onPress={ignore}
          />
          {canary ? (
            <SettingsNavRow
              icon="key"
              title="STRIPE_BACKUP_KEY"
              subtitle="Trap · set up by Verity"
              onPress={ignore}
            />
          ) : null}
          <SettingsNavRow
            icon="key"
            title="MAILCHIMP_API_KEY"
            subtitle="Everyone in the project"
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      {shared ? (
        <SettingsGroup title="From other projects">
          <SettingsListPanel>
            <Row
              leading={{ icon: 'key' }}
              title="APP_STORE_CONNECT_KEY"
              subtitle="From Website · Everyone who can work with code"
            />
          </SettingsListPanel>
        </SettingsGroup>
      ) : null}
      <SettingsGroup
        title="Emergency stop"
        description="Blocks every secret of this project at once, for example when an agent behaves unexpectedly. Resuming needs Face ID on a device that approves secrets."
      >
        <Button label="Stop all secrets" variant="destructive" onPress={ignore} fullWidth />
      </SettingsGroup>
      <SettingsGroup
        title="Advanced"
        description={
          browser
            ? 'Turn the trap off in the Verity app.'
            : 'A fake secret that catches hijacked agents. A normal agent never touches it. If one does, Verity stops all secrets.'
        }
      >
        <SettingsListPanel>
          <ToggleRow
            leading={{ icon: 'shield' }}
            title="Trap secret"
            subtitle={canary ? 'On' : 'Off'}
            value={canary}
            disabled={browser}
            onValueChange={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      {sheet}
    </SettingsScaffold>
  );
}

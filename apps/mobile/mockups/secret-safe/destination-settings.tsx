import type { ReactNode } from 'react';

import { UsageChoice } from '../../components/settings/SafeSecretParts';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, Row } from '../../components/ui';
import { ignore } from './parts';

export function DestinationSettings({ sheet }: { sheet?: ReactNode }) {
  return (
    <SettingsScaffold
      title="STRIPE_SECRET_KEY"
      detail
      state={{ error: undefined, saving: false }}
      footer={<Button label="Delete secret" variant="destructive" fullWidth onPress={ignore} />}
    >
      <SettingsGroup title="Value">
        <SettingsListPanel>
          <Row leading={{ icon: 'clock' }} title="Changed Dec 3, 2026" subtitle="Version 2" />
          <SettingsNavRow icon="edit-2" title="Replace value" onPress={ignore} />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup
        title="Destinations"
        description="Hosts that can receive this secret over HTTPS."
      >
        <SettingsListPanel>
          <Row leading={{ icon: 'globe' }} title="api.stripe.com" />
          <SettingsNavRow icon="plus" title="Add destination" onPress={ignore} />
        </SettingsListPanel>
      </SettingsGroup>
      <UsageChoice selected="code" disabled={false} onSelect={ignore} />
      <SettingsGroup title="Projects">
        <SettingsListPanel>
          <SettingsNavRow
            icon="folder"
            title="Use in other projects"
            subtitle="Same secret, no copy"
            value="Website"
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      {sheet}
    </SettingsScaffold>
  );
}

import { UsageChoice } from '../../components/settings/SafeSecretParts';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, Row, ToggleRow } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

export default function SecretDetailMockup() {
  return (
    <SettingsScaffold
      title="ATTENDEE_API_KEY"
      detail
      state={{ error: undefined, saving: false }}
      footer={<Button label="Delete secret" variant="destructive" fullWidth onPress={ignore} />}
    >
      <SettingsGroup title="Value">
        <SettingsListPanel>
          <Row leading={{ icon: 'clock' }} title="Changed Dec 3, 2026" subtitle="Version 2" />
          <SettingsNavRow
            icon="edit-2"
            title="Replace value"
            subtitle="Confirm the new version with Face ID"
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup title="Protection">
        <SettingsListPanel>
          <ToggleRow
            leading={{ icon: 'shield' }}
            title="Approve every use on a device"
            subtitle="The Safe checks the device signature each time."
            value
            onValueChange={ignore}
          />
          <SettingsNavRow
            icon="bell"
            title="Mark as canary"
            subtitle="A decoy that stops projects on use."
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup
        title="Destinations"
        description="Hosts that can receive this secret over HTTPS."
      >
        <SettingsListPanel>
          <Row leading={{ icon: 'globe' }} title="events.example.com" />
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
    </SettingsScaffold>
  );
}

import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Row } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

export default function DevicesMockup() {
  return (
    <SettingsScaffold title="Secrets" detail state={{ error: undefined, saving: false }}>
      <SettingsGroup title="Stored in Verity">
        <SettingsListPanel>
          <SettingsNavRow
            icon="key"
            title="ATTENDEE_API_KEY"
            subtitle="Device approval required"
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup
        title="Approval devices"
        description="These devices can approve protected secrets in every project on this server."
      >
        <SettingsListPanel>
          <Row
            leading={{ icon: 'smartphone' }}
            title="This iPhone"
            subtitle="Registered with the Safe · Face ID"
          />
          <SettingsNavRow
            icon="plus"
            title="Add another device"
            subtitle="Confirm the new device on this iPhone."
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup title="Doppler">
        <SettingsListPanel>
          <SettingsNavRow
            icon="cloud"
            title="Doppler"
            subtitle="Projects and configs"
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

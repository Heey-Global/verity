import {
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { HintBox, Row } from '../../components/ui';

export default function CanaryAlertMockup() {
  return (
    <SettingsScaffold title="Security alert" detail state={{ error: undefined, saving: false }}>
      <HintBox
        title="Canary triggered in Shop"
        message="An attempt to use STRIPE_BACKUP_KEY triggered the emergency stop for this project."
      />
      <SettingsGroup title="Alert details">
        <SettingsListPanel>
          <Row leading={{ icon: 'folder' }} title="Project" subtitle="Shop" />
          <Row leading={{ icon: 'key' }} title="Canary secret" subtitle="STRIPE_BACKUP_KEY" />
          <Row leading={{ icon: 'clock' }} title="Time" subtitle="9 Dec 2026, 14:32 UTC" />
          <Row
            leading={{ icon: 'shield' }}
            title="Emergency stop"
            subtitle="Active for Shop · Stop #7"
          />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, Row } from '../../components/ui';
import { AudienceChoice, ignore } from './parts';

/** Tapping a secret in the list. The value is never shown, only replaced. */
export default function SecretDetailMockup() {
  return (
    <SettingsScaffold
      title="STRIPE_SECRET_KEY"
      detail
      state={{ error: undefined, saving: false }}
      footer={<Button label="Delete secret" variant="destructive" fullWidth onPress={ignore} />}
    >
      <SettingsGroup title="Value">
        <SettingsListPanel>
          <Row leading={{ icon: 'clock' }} title="Saved 3 Dec 2026" subtitle="By Anna" />
          <SettingsNavRow icon="edit-2" title="Replace value" onPress={ignore} />
        </SettingsListPanel>
      </SettingsGroup>
      <AudienceChoice selected="code" />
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

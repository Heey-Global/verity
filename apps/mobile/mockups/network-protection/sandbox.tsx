import {
  SettingsGroup,
  SettingsListPanel,
  SettingsPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, Row, StatusDot, Text } from '../../components/ui';
import { ignore } from './parts';

export default function Sandbox() {
  return (
    <SettingsScaffold title="Sandbox" detail>
      <SettingsGroup
        title="Shop App · Sandbox"
        trailing={<StatusDot intent="ready" label="Running" />}
      >
        <SettingsPanel>
          <Text tone="muted">
            Sessions run inside this workspace. Pausing stops it; your files stay.
          </Text>
          <Button label="Pause" onPress={ignore} />
        </SettingsPanel>
      </SettingsGroup>
      <SettingsGroup title="Update">
        <SettingsListPanel>
          <Row title="Sandbox image" subtitle="Up to date" />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

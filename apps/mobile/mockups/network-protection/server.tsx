import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
  SettingsToggleRow,
} from '../../components/settings/SettingsChrome';
import { HintBox, Row, StatusDot, Text } from '../../components/ui';
import { ignore } from './parts';

export default function Server() {
  return (
    <SettingsScaffold title="Network protection" detail>
      <SettingsGroup title="All projects">
        <SettingsListPanel>
          <SettingsToggleRow
            label="Network protection"
            subtitle="Projects only reach hosts you allow"
            value
            onValueChange={ignore}
          />
          <Row
            title="This server"
            leading={{ icon: 'shield', intent: 'ready' }}
            trailing={<StatusDot intent="ready" label="Ready" />}
          />
        </SettingsListPanel>
        <Text variant="bodySmall" tone="muted">
          Applies the next time a project starts.
        </Text>
      </SettingsGroup>
      <SettingsGroup title="Activity">
        <SettingsListPanel>
          <SettingsNavRow
            icon="activity"
            title="Network activity"
            subtitle="What was allowed or blocked"
            onPress={ignore}
          />
        </SettingsListPanel>
        <Text variant="bodySmall" tone="muted">
          You allow hosts in each project's settings.
        </Text>
      </SettingsGroup>
      <HintBox
        title="Still in testing"
        message="Some package installs may fail, and previews don't work while this is on."
      />
    </SettingsScaffold>
  );
}

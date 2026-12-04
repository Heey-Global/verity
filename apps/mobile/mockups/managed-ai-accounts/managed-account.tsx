import {
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Group, Row, StatusTag, Text, Toggle } from '../../components/ui';
import { ignore, ProviderMark } from './parts';

/** One managed account from the member's side: usable and selectable, not editable. */
export default function ManagedAccountMockup() {
  return (
    <SettingsScaffold title="Claude" detail state={{ error: undefined, saving: false }}>
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="claude" /> }}
          title="Max 20x"
          subtitle="Managed by the server administrator"
          trailing={<StatusTag intent="ready" label="Connected" />}
        />
      </Group>
      <Text variant="bodySmall" tone="muted">
        The administrator signed this account in for you. Signing in again and removing it happen
        there; you can use it and make it your default.
      </Text>
      <SettingsGroup title="Use">
        <SettingsListPanel>
          <Row
            title="Default for Claude"
            subtitle="New sessions start on this account"
            trailing={<Toggle value />}
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

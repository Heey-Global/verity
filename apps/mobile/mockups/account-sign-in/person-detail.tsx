import {
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, Group, Row, StatusTag, Toggle } from '../../components/ui';
import { ignore, ProviderMark } from '../managed-ai-accounts/parts';

/** One of the person's own accounts, expired; "Sign in again" leads. */
export default function PersonDetailMockup() {
  return (
    <SettingsScaffold
      title="Claude"
      detail
      state={{ error: undefined, saving: false }}
      footer={<Button label="Remove account" variant="destructive" onPress={ignore} fullWidth />}
    >
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="claude" /> }}
          title="Pro"
          subtitle="Personal"
          trailing={<StatusTag intent="needsSetup" label="Expired" />}
        />
        <Row leading={{ icon: 'refresh-cw' }} title="Sign in again" onPress={ignore} />
        <Row leading={{ icon: 'edit-2' }} title="Rename" onPress={ignore} />
      </Group>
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

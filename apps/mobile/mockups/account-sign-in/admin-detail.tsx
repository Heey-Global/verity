import {
  SettingsChoiceRow,
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, Group, Row, StatusTag } from '../../components/ui';
import { ignore, ProviderMark } from '../managed-ai-accounts/parts';

/** One managed account as the administrator sees it; expired, "Sign in again" leads. */
export default function AdminDetailMockup() {
  return (
    <SettingsScaffold
      title="Max 20x"
      detail
      state={{ error: undefined, saving: false }}
      footer={<Button label="Remove account" variant="destructive" onPress={ignore} fullWidth />}
    >
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="claude" /> }}
          title="Max 20x"
          subtitle="Signed in 34 days ago"
          trailing={<StatusTag intent="needsSetup" label="Expired" />}
        />
        <Row leading={{ icon: 'refresh-cw' }} title="Sign in again" onPress={ignore} />
        <Row leading={{ icon: 'edit-2' }} title="Rename" onPress={ignore} />
      </Group>
      <SettingsGroup
        title="Assigned to"
        description="One person at a time. Reassigning stops running turns on this account; the person keeps any account of their own."
      >
        <SettingsListPanel>
          <SettingsChoiceRow
            title="Lena Hoffmann"
            subtitle="This account"
            selected
            onPress={ignore}
          />
          <SettingsChoiceRow
            title="Maya Chen"
            subtitle="Codex · Team"
            selected={false}
            onPress={ignore}
          />
          <SettingsChoiceRow
            title="Nobody"
            subtitle="Keep the account free"
            selected={false}
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

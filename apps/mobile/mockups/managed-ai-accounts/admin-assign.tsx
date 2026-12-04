import {
  SettingsChoiceRow,
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, Group, Row, StatusTag } from '../../components/ui';
import { ignore, ProviderMark } from './parts';

/** One managed account from the administrator's side: who uses it, and its sign-in. */
export default function AdminAssignMockup() {
  return (
    <SettingsScaffold
      title="Claude · Max 20x"
      detail
      state={{ error: undefined, saving: false }}
      footer={<Button label="Remove account" variant="destructive" onPress={ignore} fullWidth />}
    >
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="claude" /> }}
          title="Max 20x"
          subtitle="max@example.com"
          trailing={<StatusTag intent="ready" label="Connected" />}
        />
        <Row leading={{ icon: 'refresh-cw' }} title="Sign in again" onPress={ignore} />
      </Group>
      <SettingsGroup
        title="Assigned to"
        description="One person at a time. Reassigning stops running turns on this account; the person keeps any account of their own."
      >
        <SettingsListPanel>
          <SettingsChoiceRow
            title="Max Mustermann"
            subtitle="Also has Claude · Max 5x"
            selected
            onPress={ignore}
          />
          <SettingsChoiceRow
            title="Erika Musterfrau"
            subtitle="Has Codex · Pro"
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

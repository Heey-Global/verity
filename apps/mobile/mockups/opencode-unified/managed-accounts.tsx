import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Group, Row, SectionHeader, StatusTag, Text } from '../../components/ui';
import { ignore, ProviderMark } from './parts';

/** Managed AI accounts with the older instance-wide OpenCode provider, listed only while it is set up. */
export default function ManagedAccounts() {
  return (
    <SettingsScaffold
      title="Managed AI accounts"
      detail
      footer={<Button label="Add account" onPress={ignore} fullWidth />}
    >
      <Text variant="bodySmall" tone="muted">
        Accounts you sign in and hand to team members. Members can still add their own.
      </Text>
      <SectionHeader title="Assigned" />
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="claude" /> }}
          title="Claude · Max 20x"
          subtitle="Holger"
          trailing={<StatusTag intent="ready" label="Connected" />}
          navigates
          onPress={ignore}
        />
      </Group>
      <SectionHeader title="Shared" />
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="opencode" /> }}
          title="OpenCode · Experiential Labs"
          subtitle="2 members · 4 models"
          navigates
          onPress={ignore}
        />
      </Group>
      <SectionHeader title="Instance" />
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="opencode" /> }}
          title="OpenCode · Instance"
          subtitle="Older setup for the whole server"
          trailing={<StatusTag intent="needsSetup" label="No key" />}
          navigates
          onPress={ignore}
        />
      </Group>
    </SettingsScaffold>
  );
}

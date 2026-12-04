import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Group, Row, SectionHeader, StatusTag, Text } from '../../components/ui';
import { ignore, ProviderMark } from './parts';

/** Settings › Services › Managed AI accounts: what the administrator signed in and handed out. */
export default function AdminAccountsMockup() {
  return (
    <SettingsScaffold
      title="Managed AI accounts"
      detail
      state={{ error: undefined, saving: false }}
      footer={<Button label="Add account" onPress={ignore} fullWidth />}
    >
      <Text variant="bodySmall" tone="muted">
        Accounts you sign in and hand to team members. Each belongs to one person at a time; members
        can still add their own.
      </Text>
      <SectionHeader title="Assigned" />
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="claude" /> }}
          title="Claude · Max 20x"
          subtitle="Max Mustermann"
          trailing={<StatusTag intent="ready" label="Connected" />}
          navigates
          onPress={ignore}
        />
        <Row
          leading={{ element: <ProviderMark provider="claude" /> }}
          title="Claude · Max 5x"
          subtitle="Max Mustermann"
          trailing={<StatusTag intent="ready" label="Connected" />}
          navigates
          onPress={ignore}
        />
        <Row
          leading={{ element: <ProviderMark provider="codex" /> }}
          title="Codex · Pro"
          subtitle="Erika Musterfrau"
          trailing={<StatusTag intent="needsSetup" label="Sign in" />}
          navigates
          onPress={ignore}
        />
      </Group>
      <SectionHeader title="Not assigned" />
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="claude" /> }}
          title="Claude · Max 5x"
          subtitle="Signed in 3 days ago"
          trailing={<Button label="Assign" size="small" variant="secondary" onPress={ignore} />}
        />
      </Group>
    </SettingsScaffold>
  );
}

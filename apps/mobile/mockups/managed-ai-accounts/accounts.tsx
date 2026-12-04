import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Group, Row, SectionHeader, StatusTag } from '../../components/ui';
import { ignore, ProviderMark } from './parts';

/**
 * Settings › AI Account, one section per provider: the person’s accounts of it,
 * then one more to connect; every provider uses the same Connect button.
 */
export default function AccountsMockup() {
  return (
    <SettingsScaffold title="AI Account" detail state={{ error: undefined, saving: false }}>
      <SectionHeader title="Claude" />
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="claude" /> }}
          title="Max 20x"
          subtitle="Managed"
          trailing={<StatusTag intent="action" label="Default" />}
          navigates
          onPress={ignore}
        />
        <Row
          leading={{ element: <ProviderMark provider="claude" /> }}
          title="Max 5x"
          subtitle="Managed"
          trailing={<StatusTag intent="ready" label="Connected" />}
          navigates
          onPress={ignore}
        />
        <Row
          leading={{ element: <ProviderMark provider="claude" /> }}
          title="Pro"
          subtitle="Personal"
          trailing={<StatusTag intent="ready" label="Connected" />}
          navigates
          onPress={ignore}
        />
        <Row
          leading={{ icon: 'plus', quiet: true }}
          title="Another Claude account"
          subtitle="Sign in with your own Claude account"
          trailing={<Button label="Connect" size="small" variant="secondary" onPress={ignore} />}
        />
      </Group>
      <SectionHeader title="Codex" />
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="codex" /> }}
          title="Codex"
          subtitle="Sign in with your ChatGPT account"
          trailing={<Button label="Connect" size="small" variant="secondary" onPress={ignore} />}
        />
      </Group>
      <SectionHeader title="OpenCode" />
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="opencode" /> }}
          title="OpenCode"
          subtitle="Your own provider address and API key"
          trailing={<Button label="Connect" size="small" variant="secondary" onPress={ignore} />}
        />
      </Group>
    </SettingsScaffold>
  );
}

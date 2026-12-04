import { View } from 'react-native';

import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Group, Row, SectionHeader, StatusTag } from '../../components/ui';
import { ignore, ProviderMark } from '../managed-ai-accounts/parts';

/**
 * Settings › AI Account as the app draws it today. An expired account reads
 * "Sign-in expired"; a managed one says whom to ask.
 */
export default function PersonListMockup() {
  return (
    <SettingsScaffold title="AI Account" detail state={{ error: undefined, saving: false }}>
      <View>
        <SectionHeader title="Claude" />
        <Group>
          <Row
            leading={{ element: <ProviderMark provider="claude" /> }}
            title="Pro"
            subtitle="Personal · Default"
            trailing={<StatusTag intent="needsSetup" label="Expired" />}
            navigates
            onPress={ignore}
          />
          <Row
            leading={{ element: <ProviderMark provider="claude" /> }}
            title="Max 20x"
            subtitle="Managed · ask your administrator"
            trailing={<StatusTag intent="needsSetup" label="Expired" />}
            navigates
            onPress={ignore}
          />
          <Row
            leading={{ icon: 'plus', quiet: true }}
            title="Another Claude account"
            subtitle="Sign in with your Claude account"
            trailing={<Button label="Connect" size="small" variant="secondary" onPress={ignore} />}
          />
        </Group>
      </View>
      <View>
        <SectionHeader title="Codex" />
        <Group>
          <Row
            leading={{ element: <ProviderMark provider="codex" /> }}
            title="Codex"
            subtitle="Sign in with your ChatGPT account"
            trailing={<Button label="Connect" size="small" variant="secondary" onPress={ignore} />}
          />
        </Group>
      </View>
      <View>
        <SectionHeader title="OpenCode" />
        <Group>
          <Row
            leading={{ element: <ProviderMark provider="opencode" /> }}
            title="OpenCode"
            subtitle="Your own provider address and API key"
            trailing={<Button label="Connect" size="small" variant="secondary" onPress={ignore} />}
          />
        </Group>
      </View>
    </SettingsScaffold>
  );
}

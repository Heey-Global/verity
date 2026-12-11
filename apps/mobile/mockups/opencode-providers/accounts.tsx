import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Group, Row, SectionHeader, StatusTag } from '../../components/ui';
import { ignore, ProviderMark } from '../ai-accounts/parts';

const sections = [
  {
    title: 'Claude',
    provider: 'claude',
    accounts: [
      ['Max 20x', 'Personal'],
      ['Max 5x', 'Managed'],
    ],
    hint: 'Sign in with your Claude account',
  },
  {
    title: 'Codex',
    provider: 'codex',
    accounts: [['Codex', '']],
    hint: 'Sign in with your ChatGPT account',
  },
  {
    title: 'OpenCode',
    provider: 'opencode',
    accounts: [
      ['DeepInfra', 'Personal'],
      ['OpenRouter', 'Personal'],
      ['Experiential Labs', 'Managed'],
    ],
    hint: 'Connect with a provider address and API key',
  },
] as const;

export default function Accounts() {
  return (
    <SettingsScaffold title="AI Account" detail>
      {sections.map(({ title, provider, accounts, hint }) => (
        <View key={provider} style={styles.section}>
          <SectionHeader title={title} />
          <Group>
            {accounts.map(([name, kind], index) => {
              const isDefault = accounts.length > 1 && index === 0;
              return (
                <Row
                  key={name}
                  leading={{ element: <ProviderMark provider={provider} /> }}
                  title={name}
                  subtitle={kind || undefined}
                  trailing={
                    <StatusTag
                      intent={isDefault ? 'action' : 'ready'}
                      label={isDefault ? 'Default' : 'Connected'}
                    />
                  }
                  navigates
                  onPress={ignore}
                />
              );
            })}
            <Row
              leading={{ icon: 'plus', quiet: true }}
              title={`Add ${title} account`}
              subtitle={hint}
              trailing={<Button label="Add" size="small" variant="secondary" onPress={ignore} />}
            />
          </Group>
        </View>
      ))}
    </SettingsScaffold>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing.sm },
}));

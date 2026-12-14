import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Group, Row } from '../../components/ui';
import { ConnectionSection, ignore, Section } from './parts';

/** Adding a provider of one's own: what it is, what each field is for, what happens next. */
export default function Add() {
  return (
    <SettingsScaffold
      title="OpenCode"
      detail
      footer={<Button label="Connect" disabled onPress={ignore} fullWidth />}
    >
      <ConnectionSection intro="Connect any provider that offers an OpenAI-compatible API, such as OpenRouter or DeepInfra. Only your own sessions use this account." />
      <Section title="Models">
        <Group>
          <Row
            leading={{ icon: 'info', quiet: true }}
            title="Loaded after connecting"
            subtitle="Verity asks the provider for its models. You then choose which ones sessions offer."
          />
        </Group>
      </Section>
    </SettingsScaffold>
  );
}

import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Group, Row, StatusTag, Toggle } from '../../components/ui';
import { ConnectionSection, ignore, ModelsSection, ProviderMark, Section } from './parts';

/** A person's own provider: connection, model choice and default in one place. */
export default function Account() {
  return (
    <SettingsScaffold
      title="DeepInfra"
      detail
      footer={<Button label="Remove account" variant="destructive" onPress={ignore} fullWidth />}
    >
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="opencode" /> }}
          title="DeepInfra"
          subtitle="Personal"
          trailing={<StatusTag intent="ready" label="Connected" />}
        />
      </Group>
      <ConnectionSection
        intro="Changes are checked with the provider before they are saved."
        name="DeepInfra"
        baseUrl="https://api.deepinfra.com/v1/openai"
        saved
        action
      />
      <ModelsSection intro="Choose which models your sessions offer. Models the provider adds later are enabled automatically." />
      <Section title="Use">
        <Group>
          <Row
            title="Default for OpenCode"
            subtitle="New sessions start on this account"
            trailing={<Toggle value />}
            onPress={ignore}
          />
        </Group>
      </Section>
    </SettingsScaffold>
  );
}

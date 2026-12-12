import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Group, Row, Toggle } from '../../components/ui';
import { ignore, ModelsSection, Section } from './parts';

/** The own-account screen scrolled past its connection: model choice and default. */
export default function AccountModels() {
  return (
    <SettingsScaffold
      title="DeepInfra"
      detail
      footer={<Button label="Remove account" variant="destructive" onPress={ignore} fullWidth />}
    >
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

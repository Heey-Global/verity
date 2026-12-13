import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Group, Row, ToggleRow } from '../../components/ui';
import { ignore, ModelsSection, Section } from './parts';

/** Shared OpenCode scrolled past its connection: models, who may use it, usage. */
export default function SharedAccess() {
  return (
    <SettingsScaffold
      title="Shared OpenCode"
      detail
      footer={<Button label="Stop sharing" variant="destructive" onPress={ignore} fullWidth />}
    >
      <ModelsSection intro="Members see only the models you enable. Models the provider adds later are enabled automatically." />
      <Section title="Who may use it">
        <Group>
          <ToggleRow
            title="All members"
            subtitle="Includes you and future members"
            value={false}
            onValueChange={ignore}
          />
          <Row title="Selected members" subtitle="You, Alex" navigates onPress={ignore} />
        </Group>
      </Section>
      <Section title="Usage">
        <Group>
          <Row
            leading={{ icon: 'bar-chart-2' }}
            title="Token usage"
            subtitle="By person and model"
            navigates
            onPress={ignore}
          />
        </Group>
      </Section>
    </SettingsScaffold>
  );
}

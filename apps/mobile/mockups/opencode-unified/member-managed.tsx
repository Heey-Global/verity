import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Group, Row, StatusTag } from '../../components/ui';
import { MODELS, ProviderMark, Section } from './parts';

/** The shared provider from a member's side: usable, nothing to change. */
export default function MemberManaged() {
  return (
    <SettingsScaffold title="Experiential Labs" detail>
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="opencode" /> }}
          title="Experiential Labs"
          subtitle="Managed by the server administrator"
          trailing={<StatusTag intent="ready" label="Connected" />}
        />
      </Group>
      <Section
        title="Models"
        intro="The administrator shares this provider with you and chooses its models. Your use is counted for you."
      >
        <Group>
          {MODELS.filter((model) => model.enabled).map((model) => (
            <Row key={model.id} title={model.name} subtitle={model.id} />
          ))}
        </Group>
      </Section>
    </SettingsScaffold>
  );
}

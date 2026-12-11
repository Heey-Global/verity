import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Group, Row, SectionHeader, Sheet, ToggleRow } from '../../components/ui';
import { ignore, ProviderMark } from '../ai-accounts/parts';

export default function SelectedMembers() {
  return (
    <SettingsScaffold title="Shared OpenCode" detail>
      <SectionHeader title="Provider" />
      <Group>
        <Row
          leading={{ element: <ProviderMark provider="opencode" /> }}
          title="Experiential Labs"
          subtitle="api.experientiallabs.ai/v1"
          navigates
          onPress={ignore}
        />
      </Group>
      <SectionHeader title="Models" />
      <Group>
        <Row
          title="Available models"
          subtitle="GPT OSS 120B, Claude Sonnet 4.5"
          navigates
          onPress={ignore}
        />
      </Group>
      <SectionHeader title="Who may use it" />
      <Group>
        <ToggleRow
          title="All members"
          subtitle="Includes future members"
          value={false}
          onValueChange={ignore}
        />
        <Row title="Selected members" subtitle="Alex" navigates onPress={ignore} />
      </Group>
      <SectionHeader title="Usage" />
      <Group>
        <Row
          leading={{ icon: 'bar-chart-2' }}
          title="Token usage"
          subtitle="By person and model"
          navigates
          onPress={ignore}
        />
      </Group>
      <Sheet visible title="Selected members" onClose={ignore}>
        <Group>
          <ToggleRow title="Alex (you)" subtitle="Instance owner" value onValueChange={ignore} />
          <ToggleRow title="Tester" value={false} onValueChange={ignore} />
        </Group>
      </Sheet>
    </SettingsScaffold>
  );
}

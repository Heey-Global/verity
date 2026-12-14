import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { FilterChips, SearchField } from '../../components/ui';
import { ignore, NetworkEvents, project } from './parts';

const filters = ['All', 'Network', 'Projects', 'Builds', 'System'].map((label) => ({
  value: label,
  label,
}));

export default function Logs() {
  return (
    <SettingsScaffold title="Logs" detail>
      <SearchField value="" onChangeText={ignore} placeholder="Search logs" />
      <FilterChips
        compact
        options={filters}
        value="Network"
        onChange={ignore}
        accessibilityLabel="Show entries of"
      />
      <SettingsListPanel>
        <SettingsNavRow icon="folder" title="Project" value={project} onPress={ignore} />
      </SettingsListPanel>
      <SettingsGroup title="Today">
        <SettingsListPanel>
          <NetworkEvents />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

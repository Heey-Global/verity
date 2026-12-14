import { NetworkEventRow } from '../../components/logs/NetworkEventRow';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { FilterChips, SearchField } from '../../components/ui';
import { networkEvents } from './parts';

const ignore = () => undefined;
const filters = ['All', 'Builds', 'Images', 'Projects', 'AI accounts', 'Network', 'System'].map(
  (label) => ({ value: label, label }),
);

export default function Logs() {
  return (
    <SettingsScaffold title="Logs" detail>
      <SearchField value="" onChangeText={ignore} placeholder="Search logs" />
      <FilterChips
        wrap
        compact
        options={filters}
        value="Network"
        onChange={ignore}
        accessibilityLabel="Show entries of"
      />
      <SettingsListPanel>
        <SettingsNavRow icon="filter" title="Project" value="Shop App" onPress={ignore} />
      </SettingsListPanel>
      <SettingsGroup title="Today">
        <SettingsListPanel>
          {networkEvents.map((event) => (
            <NetworkEventRow key={event.eventId} event={event} showProject />
          ))}
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

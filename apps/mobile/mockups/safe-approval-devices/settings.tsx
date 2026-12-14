import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { ignore } from '../secret-safe/parts';

/** Settings › App & Server, with the new row beside the existing ones. */
export default function Settings() {
  return (
    <SettingsScaffold title="Settings" state={{ error: undefined, saving: false }}>
      <SettingsGroup title="App & Server">
        <SettingsListPanel>
          <SettingsNavRow icon="download" title="Updates" subtitle="Up to date" onPress={ignore} />
          <SettingsNavRow icon="shield" title="Network protection" subtitle="On" onPress={ignore} />
          <SettingsNavRow icon="archive" title="Backup" subtitle="Every 6 hours" onPress={ignore} />
          <SettingsNavRow
            icon="lock"
            title="Secret approvals"
            subtitle="2 devices"
            onPress={ignore}
          />
          <SettingsNavRow
            icon="monitor"
            title="Devices & Web Browsers"
            subtitle="3 connected"
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

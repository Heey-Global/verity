import {
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
  SettingsToggleRow,
} from '../../components/settings/SettingsChrome';
import { ignore } from './parts';

/** Replaces secret groups: the same secret switched on in further projects. */
export default function OtherProjectsMockup() {
  return (
    <SettingsScaffold
      title="Use in other projects"
      detail
      state={{ error: undefined, saving: false }}
    >
      <SettingsGroup
        title="STRIPE_SECRET_KEY"
        description="Projects where you can manage are listed. There, the same rule applies: Everyone who can work with code."
      >
        <SettingsListPanel>
          <SettingsToggleRow label="Website" value onValueChange={ignore} />
          <SettingsToggleRow label="Admin dashboard" value={false} onValueChange={ignore} />
          <SettingsToggleRow label="Newsletter" value={false} onValueChange={ignore} />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

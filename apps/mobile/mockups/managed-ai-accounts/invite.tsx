import {
  SettingsChoiceRow,
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { TeamRightsGroup } from '../../components/settings/TeamRightsGroup';
import { Button, SectionHeader, TextField } from '../../components/ui';
import { ignore } from './parts';

/**
 * The invitation screen of app/project/[id]/settings/invite.tsx, where the
 * “Max brings · Their own AI connection” row becomes a choice: a free managed
 * account, or none and Max connects their own.
 */
export default function InviteMockup() {
  return (
    <SettingsScaffold
      title="Invite to “verity”"
      detail
      state={{ error: undefined, saving: false }}
      footer={<Button label="Create invitation" onPress={ignore} fullWidth />}
    >
      <SectionHeader title="Who" />
      <TextField label="Who are you inviting?" value="Max" onChangeText={ignore} />
      <SectionHeader title="Rights in the project" />
      <TeamRightsGroup
        rights={{ canExecute: true, canCode: true, canManage: false }}
        onChange={ignore}
      />
      <SettingsGroup title="AI account" description="Max can add personal AI accounts at any time.">
        <SettingsListPanel>
          <SettingsChoiceRow
            title="Claude · Max 20x"
            subtitle="Managed"
            selected
            onPress={ignore}
          />
          <SettingsChoiceRow
            title="Claude · Max 5x"
            subtitle="Managed"
            selected={false}
            onPress={ignore}
          />
          <SettingsChoiceRow title="Their own AI connection" selected={false} onPress={ignore} />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

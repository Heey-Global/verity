import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { TeamRightsGroup } from '../../components/settings/TeamRightsGroup';
import { Button, SectionHeader, Text, TextField } from '../../components/ui';
import { ignore } from './parts';

/**
 * The invitation screen of app/project/[id]/settings/invite.tsx with one new
 * line under the rights: what the chosen rights mean for the project's secrets.
 */
export default function InviteMockup() {
  return (
    <SettingsScaffold
      title="Invite to “Shop”"
      detail
      state={{ error: undefined, saving: false }}
      footer={<Button label="Create invitation" onPress={ignore} fullWidth />}
    >
      <SectionHeader title="Who" />
      <TextField label="Who are you inviting?" value="Max" onChangeText={ignore} />
      <TextField label="Your name, as Max sees it" value="Anna" onChangeText={ignore} />
      <SectionHeader title="Rights in the project" />
      <TeamRightsGroup
        rights={{ canExecute: true, canCode: true, canManage: false }}
        onChange={ignore}
      />
      <Text variant="bodySmall" tone="muted">
        With these rights, Max’s agents can use 3 secrets of this project after approval. Max never
        sees their values.
      </Text>
    </SettingsScaffold>
  );
}

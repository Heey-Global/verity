import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, StepIntro } from '../../components/ui';
import { Locations, ignore } from './parts';

/** First setup with Premium: the locations are chosen before the key step. */
export default function Setup() {
  return (
    <SettingsScaffold
      title="Backup"
      detail
      footer={<Button label="Set up backup" icon="hard-drive" fullWidth onPress={ignore} />}
    >
      <StepIntro
        headline="Your server,"
        accent="backed up."
        lead="Settings, projects, sessions and knowledge, saved automatically every 6 hours. Encrypted, only your recovery key opens it."
      />
      <Locations premium remote />
    </SettingsScaffold>
  );
}

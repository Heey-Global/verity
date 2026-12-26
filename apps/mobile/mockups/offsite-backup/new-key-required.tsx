import { SettingsGroup, SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Group, Row, StepIntro } from '../../components/ui';
import { ignore } from './parts';

export default function NewKeyRequired() {
  return (
    <SettingsScaffold
      title="Verity Backup"
      detail
      footer={<Button label="Create new recovery key" icon="key" fullWidth onPress={ignore} />}
    >
      <StepIntro
        headline="First, a new"
        accent="recovery key."
        lead="Your current key was created before keys were sent with quantum-safe encryption. Verity Backup needs a new one."
      />
      <SettingsGroup title="What changes">
        <Group>
          <Row
            leading={{ icon: 'hard-drive' }}
            title="One full backup"
            subtitle="Takes longer and needs more space once"
          />
          <Row
            leading={{ icon: 'key', signature: true }}
            title="Keep your old key"
            subtitle="Older backups on this server still need it"
          />
          <Row
            leading={{ icon: 'cloud' }}
            title="Only new backups are uploaded"
            subtitle="Older ones stay on this server"
          />
        </Group>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

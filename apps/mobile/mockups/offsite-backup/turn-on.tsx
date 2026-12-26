import { SettingsGroup, SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Group, Row, StepIntro } from '../../components/ui';
import { ignore } from './parts';

export default function TurnOn() {
  return (
    <SettingsScaffold
      title="Verity Backup"
      detail
      footer={<Button label="Turn on Verity Backup" fullWidth onPress={ignore} />}
    >
      <StepIntro
        headline="A second copy,"
        accent="only you can open."
        lead="Survives a broken disk or a lost server. Encrypted here before upload, also against future quantum computers."
      />
      <SettingsGroup title="Uplink cannot see">
        <Group>
          <Row
            leading={{ icon: 'lock', signature: true }}
            title="Your data and names"
            subtitle="Projects, files, sessions, secrets"
          />
          <Row
            leading={{ icon: 'key', signature: true }}
            title="Your recovery key"
            subtitle="If you lose it, nobody can open the backup"
          />
        </Group>
      </SettingsGroup>
      <SettingsGroup title="Uplink can see">
        <Group>
          <Row
            leading={{ icon: 'eye' }}
            title="Size, number and time of uploads"
            subtitle="Also your subscription and server address"
          />
        </Group>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

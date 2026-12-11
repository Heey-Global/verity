import { useState } from 'react';
import { useWindowDimensions } from 'react-native';

import {
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, HintBox, Row } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

export default function EmergencyStopMockup() {
  const { width } = useWindowDimensions();
  const browserPreview = width >= 768;
  const [stopped, setStopped] = useState(true);

  return (
    <SettingsScaffold
      title="Secrets"
      detail
      state={{ error: undefined, saving: false }}
      footer={
        <Button label="Add secret" icon="plus" onPress={ignore} disabled={stopped} fullWidth />
      }
    >
      {stopped ? (
        <HintBox
          title="Project secrets stopped"
          message="Stop #7 · Canary STRIPE_BACKUP_KEY triggered at 14:32 UTC. The Safe has revoked active placeholders."
        >
          {browserPreview ? (
            <Button label="Resume in the Verity app" onPress={ignore} size="small" />
          ) : (
            <Button label="Resume with Face ID" onPress={() => setStopped(false)} size="small" />
          )}
        </HintBox>
      ) : null}
      <SettingsGroup title="Stored in Verity">
        <SettingsListPanel>
          <Row
            leading={{ icon: 'key' }}
            title="ATTENDEE_API_KEY"
            subtitle="Device approval required"
          />
          <Row leading={{ icon: 'key' }} title="MAILCHIMP_API_KEY" />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup title="Emergency stop">
        <Button
          label="Stop project secrets"
          variant="destructive"
          disabled={stopped}
          onPress={() => setStopped(true)}
          fullWidth
        />
      </SettingsGroup>
    </SettingsScaffold>
  );
}

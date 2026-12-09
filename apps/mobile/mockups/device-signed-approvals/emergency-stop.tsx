import { useState } from 'react';

import {
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, HintBox, Row } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

export default function EmergencyStopMockup() {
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
          message="Stopped by Anna at 14:32. The Safe has revoked active placeholders and blocks secret use and imports."
        >
          <Button label="Resume with Face ID" onPress={() => setStopped(false)} size="small" />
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

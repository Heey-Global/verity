import { useState } from 'react';

import {
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, HintBox, Row } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

export default function EmergencyStopMockup() {
  return <EmergencyStopPreview browser={false} />;
}

export function EmergencyStopPreview({ browser }: { browser: boolean }) {
  const [stop, setStop] = useState({ stopped: true, sequence: 7 });
  const { stopped, sequence } = stop;
  const cause =
    sequence === 7
      ? 'Canary STRIPE_BACKUP_KEY triggered at 14:32 UTC.'
      : 'You stopped project secrets manually.';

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
          message={`Stop #${sequence} · ${cause} The Safe has revoked active placeholders.`}
        >
          {browser ? (
            <Button label="Resume in the Verity app" onPress={ignore} size="small" />
          ) : (
            <Button
              label="Resume with Face ID"
              onPress={() => setStop({ stopped: false, sequence })}
              size="small"
            />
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
          onPress={() => setStop({ stopped: true, sequence: sequence + 1 })}
          fullWidth
        />
      </SettingsGroup>
    </SettingsScaffold>
  );
}

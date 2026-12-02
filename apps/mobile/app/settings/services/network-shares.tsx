import { useMemo } from 'react';

import { NetworkShareConnections } from '../../../components/settings/NetworkShareConnections';
import { SettingsMessage, SettingsScaffold } from '../../../components/settings/SettingsChrome';
import { createVerityClient } from '../../../lib/client';
import { AdministratorOnly } from '../../../components/settings/AdministratorOnly';

function NetworkSharesScreenContent() {
  const client = useMemo(() => createVerityClient(), []);
  return client ? (
    <SettingsScaffold title="Network shares" detail>
      <NetworkShareConnections client={client} />
    </SettingsScaffold>
  ) : (
    <SettingsMessage title="Not connected" subtitle="Connect to your Verity server first." />
  );
}

export default function NetworkSharesScreen() {
  return (
    <AdministratorOnly service="Network shares" screenTitle="Network shares">
      <NetworkSharesScreenContent />
    </AdministratorOnly>
  );
}

// Instance-wide connectors are an administrator's to set up; the server refuses
// everyone else. A member can still arrive here, through an older link or a
// screen that offered the way in, and then reads why rather than "forbidden".
import { useMemo, type ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { createVerityClient } from '../../lib/client';
import { useIsAdministrator } from '../../lib/useIsAdministrator';
import { SettingsMessage } from './SettingsChrome';
import { settingsStyles as styles } from './settingsStyles';

export function AdministratorOnly({
  service,
  screenTitle = service,
  children,
}: {
  /** The service as the sentence names it, e.g. "Matrix". */
  service: string;
  screenTitle?: string;
  children: ReactNode;
}) {
  const { theme } = useUnistyles();
  // Without a server there is no role to ask; the screen says "Not connected".
  const connected = useMemo(() => createVerityClient() !== null, []);
  const administrator = useIsAdministrator(connected);
  if (!connected) return <>{children}</>;
  if (administrator === undefined) {
    // Rendering the screen before the role is known would fire its requests and
    // show their refusals for a moment.
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={theme.colors.text} />
      </View>
    );
  }
  if (!administrator) {
    return (
      <SettingsMessage
        title="Set up by an administrator"
        subtitle={`${service} is connected once for the whole Verity server. Ask an administrator of this server if your project needs it.`}
        screenTitle={screenTitle}
      />
    );
  }
  return <>{children}</>;
}

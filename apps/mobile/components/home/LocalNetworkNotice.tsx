import AsyncStorage from '@react-native-async-storage/async-storage';
import type { VerityClient } from '@verity/mobile';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { getVerityBaseUrl } from '../../lib/client';
import { getServerProfile } from '../../lib/serverProfile';
import { Button, Card, CardHead, StatusTag, Text } from '../ui';

/** Per server, by its identity: a paired server keeps it when its address changes. */
const storageKey = (): string =>
  `verity.localNetworkNotice.v1.dismissed:${getServerProfile()?.serverId ?? getVerityBaseUrl() ?? ''}`;

/**
 * Said once after the update that closed the local network to existing projects. Only people
 * who may read the server's settings see it; everyone else meets the change as an approval.
 */
export function LocalNetworkNotice({ client }: { client: VerityClient }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let active = true;
    void Promise.resolve()
      .then(async () => {
        if ((await AsyncStorage.getItem(storageKey())) !== null) return false;
        return (await client.getVeritySettings())?.localNetworkChanged === true;
      })
      .then((show) => {
        if (active) setVisible(show);
      })
      // Home never turns into an error screen for a notice.
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client]);
  if (!visible) return null;
  return (
    <Card stacked>
      <CardHead
        title="Local network now needs approval"
        subtitle="Changed with a recent server update"
        trailing={<StatusTag intent="optional" label="New" />}
      />
      <Text variant="bodySmall" tone="muted">
        Sandboxes can no longer reach your NAS or other devices on your network or VPN on their own.
        When a session needs one, Verity asks you first. Internet access and connected network
        shares work as before.
      </Text>
      <View style={styles.actions}>
        <Button
          size="small"
          variant="secondary"
          label="Got it"
          onPress={() => {
            setVisible(false);
            void AsyncStorage.setItem(storageKey(), '1').catch(() => undefined);
          }}
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: 'row', gap: theme.spacing.sm },
}));

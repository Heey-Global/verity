import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LocalNetworkProblem, VerityClient } from '@verity/mobile';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { getVerityBaseUrl } from '../../lib/client';
import { localNetworkProblemText } from '../../lib/localNetworkProblem';
import { getServerProfile } from '../../lib/serverProfile';
import { Button, Card, CardHead, StatusTag, Text } from '../ui';

/** Per server, by its identity: a paired server keeps it when its address changes. */
const storageKey = (): string =>
  `verity.localNetworkNotice.v1.dismissed:${getServerProfile()?.serverId ?? getVerityBaseUrl() ?? ''}`;

/**
 * What people have to know about the block without opening a project. A missing block stays
 * until it works: after an update nobody would otherwise learn that sandboxes are open. That
 * it exists is said once. Only people who may read the server's settings see either.
 */
export function LocalNetworkNotice({ client }: { client: VerityClient }) {
  const [visible, setVisible] = useState(false);
  const [problem, setProblem] = useState<LocalNetworkProblem>();
  const load = useCallback(() => {
    let active = true;
    void Promise.resolve()
      .then(() => client.getVeritySettings())
      .then(async (settings) => {
        const announce =
          settings?.localNetworkChanged === true &&
          (await AsyncStorage.getItem(storageKey())) === null;
        if (!active) return;
        setProblem(settings?.localNetworkProblem);
        setVisible(announce);
      })
      // Home never turns into an error screen for a notice.
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client]);
  // Again on every return to Home, so a repaired block takes its warning away.
  useFocusEffect(load);
  if (problem !== undefined) {
    const text = localNetworkProblemText(problem);
    return (
      <Card stacked>
        <CardHead
          title="Local network is open"
          subtitle={text.cause}
          trailing={<StatusTag intent="needsSetup" label="Open" />}
        />
        <Text variant="bodySmall" tone="muted">
          Sandboxes can reach your NAS and other devices on your network or VPN without asking.{' '}
          {text.action} Verity keeps trying.
        </Text>
        <View style={styles.actions}>
          <Button
            size="small"
            variant="secondary"
            label="Open server logs"
            onPress={() => router.push('/settings/audit-logs?category=system' as Href)}
          />
        </View>
      </Card>
    );
  }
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

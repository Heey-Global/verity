import { useState } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SettingsGroup, SettingsListPanel } from '../../components/settings/SettingsChrome';
import { Button, Row, Sheet, TextField } from '../../components/ui';
import { DestinationSettings } from './destination-settings';
import { ignore } from './parts';

export default function AddDestination() {
  const suggestedHost = 'connect.stripe.com';
  const [host, setHost] = useState('');
  return (
    <DestinationSettings
      sheet={
        <Sheet
          visible
          title="Add destination"
          onClose={ignore}
          footer={
            <Button label="Add destination" fullWidth disabled={!host.trim()} onPress={ignore} />
          }
        >
          <View style={styles.fields}>
            <TextField
              label="Hostname"
              placeholder="api.example.com"
              value={host}
              onChangeText={setHost}
              literal
            />
            <SettingsGroup title="Suggested for Stripe">
              <SettingsListPanel>
                <Row
                  leading={{ icon: 'globe' }}
                  title={suggestedHost}
                  subtitle="Stripe Connect"
                  onPress={() => setHost(suggestedHost)}
                />
              </SettingsListPanel>
            </SettingsGroup>
          </View>
        </Sheet>
      }
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  fields: { gap: theme.spacing.md },
}));

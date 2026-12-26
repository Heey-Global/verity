import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Button, Sheet, Text, TextField } from '../../components/ui';
import { ignore, NAS, NetworkPage } from './parts';

/** Allowing a device before a session asks for it. */
export default function AllowLocalDevice() {
  return (
    <NetworkPage
      overlay={
        <Sheet
          visible
          title="Allow a local device"
          onClose={ignore}
          footer={<Button label="Allow for this project" fullWidth onPress={ignore} />}
        >
          <View style={styles.fields}>
            <TextField label="IP address" value={NAS} onChangeText={ignore} literal />
            <TextField label="Port" value="445" onChangeText={ignore} keyboardType="number-pad" />
            <Text variant="bodySmall" tone="muted">
              Every session in this project can then reach this device on this port, until you
              remove the rule. For a device in your tailnet, enter its Tailscale address.
            </Text>
          </View>
        </Sheet>
      }
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  fields: { gap: theme.spacing.md },
}));

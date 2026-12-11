import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Button, Sheet, Text } from '../../components/ui';
import { ignore } from '../secret-safe/parts';
import { ApprovalsScreen, Digits, iphone } from './parts';

/** iPhone: the request from the iPad, opened from its notification. */
export default function IphoneConfirm() {
  return (
    <ApprovalsScreen
      devices={[{ ...iphone, current: true }]}
      removable={false}
      footnote="Add a second device so you can still approve if you lose this one."
    >
      <Sheet
        visible
        title="Let Holger’s iPad approve secrets?"
        onClose={ignore}
        footer={
          <View style={styles.actions}>
            <Button label="Confirm with Face ID" fullWidth onPress={ignore} />
            <Button label="Deny" variant="secondary" fullWidth onPress={ignore} />
          </View>
        }
      >
        <Text tone="muted">Requested just now. Your iPad must show the same numbers:</Text>
        <Digits />
        <Text variant="footnote" tone="muted">
          Different numbers, or you did not ask? Deny.
        </Text>
      </Sheet>
    </ApprovalsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { gap: theme.spacing.sm },
}));

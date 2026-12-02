// In a shared project a message runs only on its sender's own AI account (ADR
// 0023 §3). Without one the server refuses it, and saying so only after the
// person has written it reads as a failure. This card says it first, above a
// locked composer, with the way to fix it.
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Button, Card, CardHead, CardInset } from '../ui';

export function AiAccountRequired({
  reason,
  onReturn,
}: {
  /** The server's own words for the refusal: which account is missing. */
  reason: string;
  /** Called when the screen is shown again, e.g. after connecting the account. */
  onReturn: () => void;
}) {
  const shown = useRef(false);
  // Held in a ref so a new callback identity is not mistaken for a return.
  const returned = useRef(onReturn);
  returned.current = onReturn;
  useFocusEffect(
    useCallback(() => {
      if (shown.current) returned.current();
      shown.current = true;
    }, []),
  );
  return (
    <View style={styles.wrap}>
      <Card stacked attention>
        <CardHead
          leading={{ icon: 'user' }}
          title="Connect your own AI account"
          subtitle={reason}
        />
        <CardInset>
          <Button label="Connect AI account" onPress={() => router.push('/settings/ai-accounts')} />
        </CardInset>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: { paddingHorizontal: theme.spacing.md, paddingBottom: theme.spacing.sm },
}));

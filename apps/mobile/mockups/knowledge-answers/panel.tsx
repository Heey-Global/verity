import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Mine, Reply, VeritySheet } from '../assistant-handoff-results/parts';
import { PAIRING_SOURCES, SourceRows } from './sources';

/** An answer from project knowledge, with the pages it rests on below it. */
export default function PanelAnswerMockup() {
  return (
    <VeritySheet>
      <Mine text="Wie funktioniert das neue Koppeln?" />
      <Reply text="Ein erneut gekoppeltes Gerät ersetzt seinen alten Eintrag, sobald es zum ersten Mal benutzt wird. Bis dahin funktioniert der alte Zugang weiter; eine nie benutzte Kopplung verfällt nach 24 Stunden." />
      <View style={styles.sources}>
        <SourceRows sources={PAIRING_SOURCES} />
      </View>
    </VeritySheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  sources: { paddingLeft: theme.spacing.xl },
}));

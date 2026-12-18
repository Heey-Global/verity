import type { WikiProposalToolView } from '@verity/mobile';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Button, Card, CardHead, Text } from '../ui';
import { pushKnowledge } from './knowledgeScope';

/**
 * A Wiki change an agent proposed in this chat. The card only points to the
 * review; nothing changes in the Wiki until someone applies it there.
 */
export function WikiProposalToolCard({ view }: { view: WikiProposalToolView }) {
  const pages = `${String(view.pages)} ${view.pages === 1 ? 'page' : 'pages'} to review`;
  return (
    <Card stacked>
      <CardHead title="Wiki proposal" subtitle={`${view.title} · ${pages}`} />
      <Text variant="bodySmall" tone="muted">
        Nothing changes in the Wiki until you apply it. Open proposals also wait under Wiki › To
        review.
      </Text>
      <View style={styles.actions}>
        <Button
          label="Review"
          size="compact"
          onPress={() =>
            pushKnowledge(
              { kind: 'project', projectId: view.projectId },
              { proposal: view.proposalId },
            )
          }
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.spacing.sm },
}));

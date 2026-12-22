import { planProposalContent, type SessionProgressView } from '@verity/mobile';
import type { ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { BranchPullRequest } from '../../hooks/useBranches';
import { SessionProgress } from '../../components/session/SessionProgress';
import { Text } from '../../components/ui';

const ignore = () => undefined;

/** A plan that lists mockups, as the agent presents it. Sample content only. */
export const SAMPLE_PLAN = `# Pricing page with spec approval

## Goal
Customers compare plans on one page, and the spec is approved from Home.

## Steps
1. **Plan overview** — Three plans side by side with a monthly/yearly toggle.
2. **Checkout** — The chosen plan opens checkout with the price carried over.
3. **Spec approval on Home** — Home lists the spec with its screens to approve.
4. **Tests** — Page, checkout and Home tests.

## Mockups
- **Home** — The spec approval on Home.
- **Spec** — The pricing page on a phone.
- **Spec · desktop** — The pricing page on a desktop.

## Acceptance criteria
- The toggle changes all three prices at once.
`;

export const SAMPLE_CONTENT = planProposalContent(SAMPLE_PLAN);

/** The session around the bar: the chat ends with the user's last message. */
export function FlowSession({
  messages,
  card,
  progress,
}: {
  messages: readonly { from: 'user' | 'agent'; text: string }[];
  card?: ReactNode;
  progress?: SessionProgressView<BranchPullRequest>;
}) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.transcript}>
        {messages.map((message, at) =>
          message.from === 'user' ? (
            <View key={at} style={styles.userMessage}>
              <Text variant="body">{message.text}</Text>
            </View>
          ) : (
            <Text key={at} variant="body">
              {message.text}
            </Text>
          ),
        )}
      </ScrollView>
      {card}
      {progress ? (
        <SessionProgress
          view={progress}
          confirmHint={() => Promise.resolve(true)}
          onMerge={null}
          onRefresh={ignore}
          onDismiss={ignore}
          onReviewMockups={ignore}
          codeHost={undefined}
        />
      ) : null}
      <View style={[styles.composer, { paddingBottom: Math.max(insets.bottom, theme.spacing.sm) }]}>
        <Text variant="body" tone="faint">
          Message this agent…
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.background },
  transcript: { padding: theme.spacing.lg, gap: theme.spacing.lg },
  userMessage: {
    alignSelf: 'flex-end',
    maxWidth: '85%',
    padding: theme.spacing.md,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  composer: {
    paddingTop: theme.spacing.md,
    paddingHorizontal: theme.spacing.lg,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
}));

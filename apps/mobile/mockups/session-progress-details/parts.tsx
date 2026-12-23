import type { ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  sessionProgress,
  sessionProgressDetails,
  type ProgressDetailsInput,
  type ProgressPhaseId,
} from '@verity/mobile';

import { SessionProgress } from '../../components/session/SessionProgress';
import { IconButton, Text } from '../../components/ui';
import type { BranchPullRequest } from '../../hooks/useBranches';

const ignore = (): void => undefined;

export const checks = (completed: number, total: number, failed = 0) => ({
  completed,
  total,
  successful: completed - failed,
  failed,
  pending: total - completed,
});

export const pullRequest: BranchPullRequest = {
  number: 42,
  title: 'Add date filter to CSV export',
  url: 'https://github.com/example/app/pull/42',
  phase: 'open',
  pipeline: 'success',
  mergeable: true,
  viewerCanMerge: true,
  headSha: 'a1c9e04b7d',
  baseRef: 'main',
  checks: checks(3, 3),
  repository: { id: 'app', name: 'app', repo: 'app', owner: 'example', isDefault: true },
};

/** The real progress bar, unfolded at one step, as the session screen renders it. */
export function UnfoldedProgress({
  input,
  open,
}: {
  input: Partial<ProgressDetailsInput<BranchPullRequest>>;
  open?: ProgressPhaseId;
}) {
  const full: ProgressDetailsInput<BranchPullRequest> = {
    pullRequests: [],
    planning: undefined,
    planWaiting: false,
    mockups: undefined,
    todo: null,
    working: false,
    branchPullRequest: undefined,
    ...input,
  };
  const view = sessionProgress(full);
  if (view === null) return null;
  return (
    <SessionProgress
      view={view}
      details={sessionProgressDetails(full, view)}
      openStep={open ?? null}
      confirmHint={async () => true}
      onMerge={async () => ({ ok: true })}
      onRefresh={ignore}
      onDismiss={ignore}
      onReviewMockups={ignore}
      onFix={async () => true}
      codeHost={undefined}
    />
  );
}

/** A phone session below its header: the end of the conversation, the bar and the composer. */
export function PhoneSession({
  messages,
  bar,
}: {
  messages: readonly { from: 'user' | 'agent'; text: string }[];
  bar: ReactNode;
}) {
  return (
    <View style={styles.screen}>
      <View style={styles.messages}>
        {messages.map((message) =>
          message.from === 'user' ? (
            <View key={message.text} style={styles.userMessage}>
              <Text variant="body">{message.text}</Text>
            </View>
          ) : (
            <Text key={message.text} variant="body">
              {message.text}
            </Text>
          ),
        )}
      </View>
      {bar}
      <View style={styles.composer}>
        <IconButton icon="plus" accessibilityLabel="Add attachment" onPress={ignore} />
        <Text variant="body" tone="faint" style={styles.flex}>
          Message this agent…
        </Text>
        <IconButton icon="mic" accessibilityLabel="Voice message" onPress={ignore} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  flex: { flex: 1 },
  screen: { flex: 1, backgroundColor: theme.colors.background },
  messages: {
    flex: 1,
    justifyContent: 'flex-end',
    overflow: 'hidden',
    paddingHorizontal: theme.spacing.lg,
    paddingBottom: theme.spacing.md,
    gap: theme.spacing.lg,
  },
  userMessage: {
    alignSelf: 'flex-end',
    maxWidth: '80%',
    padding: theme.spacing.md,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    marginHorizontal: theme.spacing.md,
    marginBottom: theme.spacing.lg,
    paddingHorizontal: theme.spacing.sm,
    paddingVertical: theme.spacing.xs,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.card,
    backgroundColor: theme.colors.surfaceAlt,
  },
}));

import type { RepoIdentity, SessionSummary } from '@verity/mobile';
import type { RefCallback } from 'react';
import { type ViewInstance, Linking, Pressable, Text } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { shownSessionIssue } from '../lib/sessionIssue';

/**
 * The issue a session works on, as a bare `#123` on its overview row — the one
 * the server names, or on an older server the one its `<type>/<issue>-<slug>`
 * branch names, as the session header shows it. Renders nothing without an
 * issue. Tappable (opens the issue on its code host) only when its repository
 * is known, so a local project never gets a broken link.
 */
export function SessionIssueRef({
  session,
  repo,
  dragExcludedRef,
}: {
  dragExcludedRef?: RefCallback<ViewInstance>;
  session: Pick<SessionSummary, 'branch' | 'issue'>;
  /** The project's default repository. */
  repo: RepoIdentity | undefined;
}) {
  const shown = shownSessionIssue(session.issue, session.branch, repo);
  if (shown === null) return null;
  const issue = shown.number;
  const label = `#${String(issue)}`;
  const { url, hostName } = shown;
  if (url === null) {
    return (
      <Text style={styles.text} accessibilityLabel={`Issue ${String(issue)}`}>
        {label}
      </Text>
    );
  }
  return (
    <Pressable
      ref={dragExcludedRef}
      collapsable={false}
      hitSlop={8}
      accessibilityRole="link"
      accessibilityLabel={`Issue ${String(issue)}. Open on ${hostName}.`}
      onPress={(event) => {
        // The row around it opens the session; on web that is a link the click
        // would otherwise bubble up to, navigating away instead of opening the issue.
        event.stopPropagation();
        // openURL rejects only if no handler can open the URL; swallow it.
        void Linking.openURL(url).catch(() => undefined);
      }}
    >
      <Text style={[styles.text, styles.link]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The row's second-line text (`rowSub` on the overview).
  text: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.footnote.fontSize,
    lineHeight: 17 * theme.fontScale,
  },
  // Tappable like the preview icon beside it, so it takes that icon's color.
  link: { color: theme.colors.action },
}));

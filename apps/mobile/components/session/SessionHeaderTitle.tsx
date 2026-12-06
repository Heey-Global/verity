import { useRef } from 'react';
import { type ViewInstance, Linking, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useAttachmentMenuAnchor } from '../../hooks/useAttachmentMenuAnchor';
import type { AttachAnchor } from '../../lib/attachMenu';
import { Icon } from '../Icon';
import { Text } from '../ui';

export interface SessionHeaderIssue {
  number: number;
  /** The issue on its code host; `null` when owner and repository are unknown. */
  url: string | null;
  /** The code host's name, spoken when the issue opens there. */
  hostName: string;
  /** Opens the issue's menu at the chip, for someone who may change the
   * link; without it a tap opens the issue (docs/session-issue-links.md). */
  onPress?: (anchor: AttachAnchor) => void;
}

/**
 * The centre of the session header: the session name with quiet context
 * underneath — the project it belongs to, the branch as a bare glyph that opens
 * the switcher (where its full name is shown) and the issue number. A
 * long-press on a header action swaps that line for the action's name (`hint`).
 *
 * The project name shrinks first when the line runs out of room, so the branch
 * glyph and the issue number stay whole. It is plain text, not a target: next
 * to the branch glyph a second small target would be easy to hit by mistake.
 */
export function SessionHeaderTitle({
  title,
  projectName,
  hint,
  branchLabel,
  onOpenBranches,
  issue,
  onAddIssue,
}: {
  title: string;
  /** `null` for a session outside a project, or while the project is unknown. */
  projectName: string | null;
  hint: string | null;
  /** The current branch, spoken by the branch glyph. */
  branchLabel: string;
  onOpenBranches: () => void;
  issue: SessionHeaderIssue | null;
  /** Links an issue to a session without one; absent where none can be. */
  onAddIssue?: () => void;
}) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.block}>
      <Text variant="row" style={styles.centred} numberOfLines={1} accessibilityRole="header">
        {title}
      </Text>
      {hint !== null ? (
        <Text variant="footnote" tone="action" style={styles.hint} numberOfLines={1}>
          {hint}
        </Text>
      ) : (
        <View style={styles.context}>
          {projectName !== null ? (
            <Text
              variant="footnote"
              style={styles.project}
              numberOfLines={1}
              accessibilityLabel={`Project ${projectName}`}
            >
              {projectName}
            </Text>
          ) : null}
          <Pressable
            onPress={onOpenBranches}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`Current branch ${branchLabel}. Tap to switch branch.`}
            style={styles.branch}
          >
            <Icon name="git-branch" size={13} color={theme.colors.textFaint} />
          </Pressable>
          {issue !== null ? (
            issue.onPress ? (
              <IssueMenuRef {...issue} onPress={issue.onPress} />
            ) : (
              <IssueRef {...issue} />
            )
          ) : onAddIssue ? (
            <Pressable
              hitSlop={6}
              style={styles.fixed}
              onPress={onAddIssue}
              accessibilityRole="button"
              accessibilityLabel="Link an issue"
            >
              <Text variant="footnote" tone="action">
                + Issue
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

// A bare issue number, tappable when `url` is known: it opens the issue on its
// code host, announced as a link, and is tinted like the app's other tappable
// meta. Without a url it stays plain, faint text and never links to a broken URL.
function IssueRef({ number, url, hostName }: SessionHeaderIssue) {
  const label = `#${String(number)}`;
  if (url === null) {
    return (
      <Text variant="footnote" style={styles.fixed} accessibilityLabel={`Issue ${String(number)}`}>
        {label}
      </Text>
    );
  }
  return (
    <Pressable
      hitSlop={6}
      style={styles.fixed}
      // openURL rejects only if no handler can open the (always https) URL; swallow
      // so it never surfaces as an unhandled rejection.
      onPress={() => void Linking.openURL(url).catch(() => undefined)}
      accessibilityRole="link"
      accessibilityLabel={`Issue ${String(number)}. Tap to open on ${hostName}.`}
    >
      <Text variant="footnote" tone="action">
        {label}
      </Text>
    </Pressable>
  );
}

// The issue number with a small chevron: a tap opens its menu (open it on the
// code host, choose another, remove the link), anchored to the chip.
function IssueMenuRef({
  number,
  onPress,
}: SessionHeaderIssue & { onPress: (anchor: AttachAnchor) => void }) {
  const { theme } = useUnistyles();
  const ref = useRef<ViewInstance>(null);
  const open = useAttachmentMenuAnchor(ref, onPress);
  return (
    <Pressable
      ref={ref}
      hitSlop={6}
      style={[styles.fixed, styles.menuRef]}
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={`Issue ${String(number)}. Tap for issue actions.`}
    >
      <Text variant="footnote" tone="action">
        #{String(number)}
      </Text>
      <Icon name="chevron-down" size={12} color={theme.colors.action} />
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Centred in the space between navigation and actions; long names shrink
  // before the action buttons do.
  block: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
    gap: 1,
  },
  centred: { textAlign: 'center' },
  hint: { textAlign: 'center', fontFamily: theme.fonts.semibold },
  context: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    maxWidth: '100%',
    gap: theme.spacing.sm,
  },
  project: { flexShrink: 1, minWidth: 0 },
  branch: { flexShrink: 0, flexDirection: 'row', alignItems: 'center' },
  fixed: { flexShrink: 0 },
  menuRef: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xxs },
}));

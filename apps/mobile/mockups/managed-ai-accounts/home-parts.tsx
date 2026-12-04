import { Stack } from 'expo-router';
import type { ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '../../components/Icon';
import { ProjectStatusDot } from '../../components/ProjectStatusDot';
import { Text } from '../../components/ui';
import { UnreadDot } from '../../components/UnreadDot';
import { WorkingDot } from '../../components/WorkingDot';

type SampleSession = { title: string; subtitle: string; running?: boolean; unread?: boolean };

const RUNNING = { label: 'Running', tone: 'done', pulsing: false, needsRepair: false } as const;

/**
 * Home with the phone's usage strip, as a team member sees it: the header and the project rows of the
 * overview (app/_layout.tsx and app/index.tsx), with what a member may not use
 * left out. The overview draws these inside its route; the mockup copies their
 * layout and styles so the screen reads exactly as Home does today.
 */
export function MemberHome({ usage, overlay }: { usage: ReactNode; overlay?: ReactNode }) {
  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <Header />
      {usage}
      <ScrollView contentContainerStyle={styles.listContent}>
        <ProjectRow
          title="Verity"
          subtitle="v2026.12.1"
          sessions={[
            {
              title: 'Rechte für eingeladene Mitglieder',
              subtitle: 'Claude Opus 5.5',
              running: true,
            },
            { title: 'Release notes', subtitle: 'Claude Sonnet 5.5', unread: true },
            { title: 'Onboarding-Texte', subtitle: 'Codex' },
          ]}
        />
      </ScrollView>
      {overlay}
    </View>
  );
}

/** The overview header without “New project”: a member cannot create projects. */
function Header() {
  const { theme } = useUnistyles();
  return (
    <View style={styles.header}>
      <View style={styles.headerRow}>
        <View style={styles.headerSide}>
          <View style={styles.headerIconButton}>
            <Icon name="more-horizontal" size={19} color={theme.colors.textMuted} />
          </View>
        </View>
        <Text style={[styles.headerTitle, styles.headerTitleHome]} accessibilityRole="header">
          Verity
        </Text>
        <View style={[styles.headerSide, styles.headerSideRight]}>
          <View style={styles.headerIconButton}>
            <Icon name="search" size={19} color={theme.colors.textMuted} />
          </View>
        </View>
      </View>
    </View>
  );
}

/** A project row without the code host button and without the vulnerability line. */
function ProjectRow({
  title,
  subtitle,
  sessions,
}: {
  title: string;
  subtitle: string;
  sessions: SampleSession[];
}) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.projectGroup}>
      <View style={[styles.projectHeader, styles.projectHeaderOpen]}>
        <View style={styles.projectToggle}>
          <View style={styles.colChevron}>
            <Icon name="chevron-down" size={18} color={theme.colors.textMuted} />
          </View>
          <View style={styles.colDot}>
            <ProjectStatusDot badge={RUNNING} />
          </View>
          <View style={styles.titleBlock}>
            <Text style={styles.projectTitle} numberOfLines={1}>
              {title}
            </Text>
            <Text style={styles.projectSubtitle} numberOfLines={1}>
              {subtitle}
            </Text>
          </View>
        </View>
        <View style={styles.projectActions}>
          <View style={styles.projectIconButton}>
            <Icon name="plus" size={20} color={theme.colors.action} />
          </View>
          <View style={styles.projectIconButton}>
            <Icon name="more-horizontal" size={20} color={theme.colors.textMuted} />
          </View>
        </View>
      </View>
      {sessions.map((session, index) => (
        <View key={session.title}>
          {index > 0 ? <View style={styles.sessionDivider} /> : null}
          <View style={styles.rowInner}>
            <View style={styles.colChevron} />
            <View style={styles.colDot}>
              {session.running ? <WorkingDot /> : session.unread ? <UnreadDot /> : null}
            </View>
            <View style={[styles.titleBlock, styles.sessionTitleBlock]}>
              <Text style={styles.sessionTitle} numberOfLines={1}>
                {session.title}
              </Text>
              <Text style={styles.rowSub} numberOfLines={1}>
                {session.subtitle}
              </Text>
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}

// Copied from app/_layout.tsx (header) and app/index.tsx (project rows).
const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.background },
  header: {
    backgroundColor: theme.colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
  },
  headerRow: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: theme.spacing.md,
  },
  headerSide: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
  },
  headerSideRight: { justifyContent: 'flex-end' },
  headerTitle: { textAlign: 'center', color: theme.colors.text, ...theme.typography.title },
  headerTitleHome: { flex: 0, flexShrink: 0, color: theme.colors.signature },
  headerIconButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.pill,
  },
  listContent: { flexGrow: 1, paddingHorizontal: theme.spacing.lg, paddingTop: theme.spacing.md },
  projectGroup: {
    overflow: 'hidden',
    backgroundColor: theme.colors.surface,
    marginHorizontal: -theme.spacing.lg,
  },
  projectHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    minHeight: 52,
    paddingVertical: theme.spacing.xs,
    paddingHorizontal: theme.spacing.lg,
  },
  projectHeaderOpen: { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  projectToggle: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    minWidth: 0,
    paddingVertical: theme.spacing.xs,
  },
  colChevron: { width: 30, alignItems: 'center', justifyContent: 'center' },
  colDot: { width: 18, alignItems: 'center', justifyContent: 'center' },
  titleBlock: { flex: 1, minWidth: 0, gap: 2, paddingLeft: theme.spacing.md },
  projectTitle: {
    minWidth: 0,
    color: theme.colors.text,
    fontSize: theme.typography.row.fontSize,
    fontFamily: theme.fonts.bold,
    lineHeight: 21 * theme.fontScale,
  },
  projectSubtitle: {
    minWidth: 0,
    flexShrink: 1,
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.footnote.fontSize,
    lineHeight: 17 * theme.fontScale,
  },
  projectActions: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  projectIconButton: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.sm,
  },
  sessionDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: theme.spacing.lg + 30 + 18 + theme.spacing.md,
    backgroundColor: theme.colors.border,
  },
  rowInner: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingVertical: theme.spacing.sm,
    paddingLeft: theme.spacing.lg,
    backgroundColor: theme.colors.surface,
  },
  sessionTitleBlock: { paddingRight: theme.spacing.lg },
  sessionTitle: {
    minWidth: 0,
    flexShrink: 1,
    color: theme.colors.text,
    fontSize: theme.typography.bodySmall.fontSize,
    fontFamily: theme.fonts.semibold,
    lineHeight: 19 * theme.fontScale,
  },
  rowSub: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.footnote.fontSize,
    lineHeight: 17 * theme.fontScale,
  },
}));

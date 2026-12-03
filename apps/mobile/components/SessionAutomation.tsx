// The operator-facing surfaces of a session automation: the bar under the
// session header, its detail sheet, and the card that turns an agent's proposal
// into an automation. Deliberately non-technical: no run ids, exit codes, or
// script output, only what runs, when, and how the last run went.
import type { AutomationProposalMessage, SessionAutomation } from '@verity/mobile';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
  automationLastRunText,
  automationNextRunText,
  automationScheduleLabel,
} from '../lib/automationText';
import { Icon } from './Icon';
import { tint } from './ui/tint';

/** One line under the session header, styled like the connected-service bars. */
export function AutomationBar({
  automation,
  onOpen,
  onDelete,
}: {
  automation: SessionAutomation;
  onOpen: () => void;
  /** Absent for someone who may not change the session's automation. */
  onDelete?: (() => void) | undefined;
}) {
  const { theme } = useUnistyles();
  const paused = automation.status === 'paused';
  return (
    <View style={styles.bar}>
      <Pressable
        style={styles.barMain}
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={`Show automation ${automation.name}`}
      >
        <Icon
          name="repeat"
          size={16}
          color={paused ? theme.colors.textMuted : theme.colors.action}
        />
        <Text style={styles.barText} numberOfLines={1}>
          {automation.name} ·{' '}
          <Text style={styles.barSchedule}>
            {paused ? 'Paused' : automationScheduleLabel(automation.schedule, automation.nextRunAt)}
          </Text>
        </Text>
      </Pressable>
      {onDelete ? (
        <Pressable
          onPress={onDelete}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Delete automation"
        >
          <Icon name="x" size={16} color={theme.colors.textMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** Plain-language details plus pause/resume and delete. */
export function AutomationSheet({
  automation,
  updating,
  onToggle,
  onDelete,
  onClose,
  readOnly = false,
}: {
  automation: SessionAutomation;
  updating: boolean;
  onToggle: () => void;
  onDelete: () => void;
  onClose: () => void;
  /** Pausing, resuming and deleting need Execute: a reader only sees the details. */
  readOnly?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const { theme } = useUnistyles();
  const paused = automation.status === 'paused';
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable
        style={styles.backdrop}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close automation"
      />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 16 }]}>
        <View style={styles.sheetHandle} />
        <Text style={styles.sheetEyebrow}>Automation</Text>
        <Text style={styles.sheetTitle}>{automation.name}</Text>
        <ScrollView style={styles.sheetBody} contentContainerStyle={styles.sheetBodyContent}>
          <Section label="When">
            <Text style={styles.sectionText}>
              {automationScheduleLabel(automation.schedule, automation.nextRunAt)}
            </Text>
            <Text style={styles.sectionHint}>{automationNextRunText(automation)}</Text>
          </Section>
          <Section label="What the agent does">
            <Text style={styles.sectionText}>{automation.prompt}</Text>
          </Section>
          {automation.script !== null ? (
            <Section label="Check before each run">
              <Text style={styles.sectionHint}>
                The agent only starts when this check finds something to do.
              </Text>
              <ScrollView style={styles.script} nestedScrollEnabled>
                <Text selectable style={styles.scriptText}>
                  {automation.script}
                </Text>
              </ScrollView>
            </Section>
          ) : null}
          <Section label="Last run">
            <Text style={styles.sectionText}>{automationLastRunText(automation)}</Text>
          </Section>
          {readOnly ? null : (
            <Text style={styles.sectionHint}>
              To change it, describe the change in this chat and confirm the new version.
            </Text>
          )}
        </ScrollView>
        {readOnly ? null : (
          <View style={styles.sheetActions}>
            <Pressable
              onPress={onToggle}
              disabled={updating}
              accessibilityRole="button"
              accessibilityLabel={paused ? 'Resume automation' : 'Pause automation'}
              style={({ pressed }) => [
                styles.secondaryButton,
                pressed ? styles.pressed : null,
                updating ? styles.disabled : null,
              ]}
            >
              {updating ? <ActivityIndicator size="small" color={theme.colors.text} /> : null}
              <Icon name={paused ? 'play' : 'pause'} size={15} color={theme.colors.text} />
              <Text style={styles.secondaryButtonText}>{paused ? 'Resume' : 'Pause'}</Text>
            </Pressable>
            <Pressable
              onPress={onDelete}
              disabled={updating}
              accessibilityRole="button"
              accessibilityLabel="Delete automation"
              style={({ pressed }) => [
                styles.secondaryButton,
                pressed ? styles.pressed : null,
                updating ? styles.disabled : null,
              ]}
            >
              <Icon name="trash-2" size={15} color={theme.colors.attention} />
              <Text style={[styles.secondaryButtonText, styles.dangerText]}>Delete</Text>
            </Pressable>
          </View>
        )}
      </View>
    </Modal>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionLabel}>{label}</Text>
      {children}
    </View>
  );
}

export type AutomationProposalState = 'idle' | 'saving' | 'saved';

/** The card an agent's proposal renders as. Nothing is scheduled until the
 * operator taps the button; a proposal with a check script runs it once first. */
export function AutomationProposalCard({
  proposal,
  state,
  current,
  error,
  disabled,
  superseded,
  currentPaused = false,
  onConfirm,
}: {
  proposal: AutomationProposalMessage['proposal'];
  state: AutomationProposalState;
  /** `same`: this exact automation is already active; `other`: confirming replaces one. */
  current: 'none' | 'same' | 'other';
  error: string | null;
  disabled: boolean;
  /** A newer proposal further down replaces this one. */
  superseded: boolean;
  /** The matching automation exists but is paused. */
  currentPaused?: boolean;
  onConfirm: () => void;
}) {
  const { theme } = useUnistyles();
  const done = state === 'saved' || current === 'same';
  const inactive = disabled || superseded || done || state !== 'idle';
  const label = done
    ? current === 'same' && currentPaused
      ? 'Automation paused'
      : 'Automation active'
    : state === 'saving'
      ? proposal.script
        ? 'Checking…'
        : 'Creating…'
      : current === 'other'
        ? 'Replace current automation'
        : 'Create automation';
  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <Icon name="repeat" size={16} color={theme.colors.action} />
        <Text style={styles.cardEyebrow}>Recurring task</Text>
      </View>
      <Text style={styles.cardTitle}>{proposal.name}</Text>
      <Text style={styles.cardSchedule}>{automationScheduleLabel(proposal.schedule)}</Text>
      {/* The agent runs this unattended on every slot; show all of it. */}
      <ScrollView style={styles.promptScroll} nestedScrollEnabled>
        <Text selectable style={styles.cardPrompt}>
          {proposal.prompt}
        </Text>
      </ScrollView>
      {proposal.script ? (
        // Confirming runs this agent-written check in the project container, now
        // and before every run, so the operator sees it before saying yes.
        <View style={styles.checkBlock}>
          <Text style={styles.cardHint}>
            Before each run this check decides whether there is anything to do. It runs once right
            away when you confirm.
          </Text>
          <ScrollView style={styles.script} nestedScrollEnabled>
            <Text selectable style={styles.scriptText}>
              {proposal.script}
            </Text>
          </ScrollView>
        </View>
      ) : null}
      {current === 'other' && !done ? (
        <Text style={styles.cardHint}>
          This session already has an automation. It will be replaced.
        </Text>
      ) : null}
      {superseded && !done ? (
        <Text style={styles.cardHint}>A newer version of this proposal is further down.</Text>
      ) : null}
      {error ? <Text style={styles.errorText}>{error}</Text> : null}
      <Pressable
        onPress={onConfirm}
        disabled={inactive}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: inactive }}
        style={[styles.confirm, inactive ? styles.disabled : null]}
      >
        {state === 'saving' ? (
          <ActivityIndicator size="small" color={theme.colors.background} />
        ) : done ? (
          <Icon name="check" size={16} color={theme.colors.background} />
        ) : null}
        <Text style={styles.confirmText}>{label}</Text>
      </Pressable>
    </View>
  );
}

/**
 * One starting point on the empty-session screen. Informational only: every
 * option starts the same way — by writing in the composer — so a tappable card
 * would promise a choice that does not exist.
 */
export function SessionStarterCard({
  icon,
  title,
  text,
  badge,
  onPress,
  accessibilityHint,
}: {
  icon: 'code' | 'message-circle' | 'repeat' | 'shield';
  title: string;
  text: string;
  badge?: string;
  /**
   * Makes the card the one actionable item among the hints: warning border, tinted
   * icon and a chevron, so it does not read like the passive cards around it.
   */
  onPress?: () => void;
  accessibilityHint?: string;
}) {
  const { theme } = useUnistyles();
  const content = (
    <>
      <View
        style={[
          styles.starterIcon,
          onPress ? { backgroundColor: tint(theme.colors.attention, 'fill') } : null,
        ]}
      >
        <Icon
          name={icon}
          size={18}
          color={onPress ? theme.colors.attention : theme.colors.action}
        />
      </View>
      <View style={styles.starterBody}>
        <View style={styles.starterTitleRow}>
          <Text style={styles.starterTitle}>{title}</Text>
          {badge ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{badge}</Text>
            </View>
          ) : null}
        </View>
        <Text style={styles.starterText}>{text}</Text>
      </View>
    </>
  );
  if (!onPress) return <View style={styles.starter}>{content}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${text}`}
      accessibilityHint={accessibilityHint}
      style={({ pressed }) => [
        styles.starter,
        styles.starterAction,
        { borderColor: tint(theme.colors.attention, 'border') },
        pressed ? styles.starterPressed : null,
      ]}
    >
      {content}
      <Icon name="chevron-right" size={20} color={theme.colors.attention} />
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.spacing.sm,
    minHeight: 40,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  barMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xs,
  },
  barText: {
    flex: 1,
    color: theme.colors.text,
    fontSize: theme.typography.bodySmall.fontSize,
    fontFamily: theme.fonts.semibold,
  },
  barSchedule: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
  },
  backdrop: {
    flex: 1,
    backgroundColor: theme.colors.scrim,
  },
  sheet: {
    backgroundColor: theme.colors.surface,
    borderTopLeftRadius: theme.radius.lg,
    borderTopRightRadius: theme.radius.lg,
    borderTopWidth: 1,
    borderColor: theme.colors.border,
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.sm,
    maxHeight: '80%',
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.border,
    marginBottom: theme.spacing.sm,
  },
  sheetEyebrow: {
    color: theme.colors.textMuted,
    fontSize: theme.typography.footnote.fontSize,
    fontFamily: theme.fonts.semibold,
    textTransform: 'uppercase',
  },
  sheetTitle: {
    color: theme.colors.text,
    fontSize: theme.typography.title.fontSize,
    fontFamily: theme.fonts.bold,
    marginTop: 2,
    marginBottom: theme.spacing.sm,
  },
  sheetBody: {
    flexGrow: 0,
  },
  sheetBodyContent: {
    gap: theme.spacing.md,
    paddingBottom: theme.spacing.md,
  },
  section: {
    gap: 4,
  },
  sectionLabel: {
    color: theme.colors.textFaint,
    fontSize: theme.typography.footnote.fontSize,
    fontFamily: theme.fonts.semibold,
    textTransform: 'uppercase',
  },
  sectionText: {
    color: theme.colors.text,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.bodySmall.fontSize,
    lineHeight: 20 * theme.fontScale,
  },
  sectionHint: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.footnote.fontSize,
    lineHeight: 18 * theme.fontScale,
  },
  sheetActions: {
    flexDirection: 'row',
    gap: theme.spacing.sm,
    paddingTop: theme.spacing.sm,
  },
  secondaryButton: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.xs,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  secondaryButtonText: {
    color: theme.colors.text,
    fontSize: theme.typography.bodySmall.fontSize,
    fontFamily: theme.fonts.semibold,
  },
  dangerText: {
    color: theme.colors.attention,
  },
  pressed: {
    opacity: 0.7,
  },
  disabled: {
    opacity: 0.5,
  },
  card: {
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    marginVertical: theme.spacing.sm,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xs,
  },
  cardEyebrow: {
    color: theme.colors.textMuted,
    fontSize: theme.typography.footnote.fontSize,
    fontFamily: theme.fonts.semibold,
    textTransform: 'uppercase',
  },
  cardTitle: {
    color: theme.colors.text,
    fontSize: theme.typography.row.fontSize,
    fontFamily: theme.fonts.bold,
  },
  cardSchedule: {
    color: theme.colors.action,
    fontSize: theme.typography.bodySmall.fontSize,
    fontFamily: theme.fonts.semibold,
  },
  promptScroll: {
    maxHeight: 240,
  },
  cardPrompt: {
    color: theme.colors.text,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.bodySmall.fontSize,
    lineHeight: 20 * theme.fontScale,
  },
  cardHint: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.footnote.fontSize,
    lineHeight: 18 * theme.fontScale,
  },
  checkBlock: {
    gap: theme.spacing.xs,
  },
  script: {
    maxHeight: 200,
    padding: theme.spacing.sm,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  scriptText: {
    color: theme.colors.text,
    fontSize: theme.typography.footnote.fontSize,
    lineHeight: 18 * theme.fontScale,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
  },
  errorText: {
    color: theme.colors.attention,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.footnote.fontSize,
  },
  confirm: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.sm,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.action,
  },
  confirmText: {
    color: theme.colors.onAction,
    fontSize: theme.typography.bodySmall.fontSize,
    fontFamily: theme.fonts.bold,
  },
  starter: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  starterAction: {
    alignItems: 'center',
  },
  starterPressed: {
    backgroundColor: theme.colors.surfaceAlt,
  },
  starterIcon: {
    width: 32,
    height: 32,
    borderRadius: theme.radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.surfaceAlt,
  },
  starterBody: {
    flex: 1,
    gap: 2,
  },
  starterTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xs,
  },
  starterTitle: {
    color: theme.colors.text,
    fontSize: theme.typography.bodySmall.fontSize,
    fontFamily: theme.fonts.bold,
  },
  starterText: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.footnote.fontSize,
    lineHeight: 18 * theme.fontScale,
  },
  badge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.action,
  },
  badgeText: {
    color: theme.colors.onAction,
    fontSize: theme.typography.caption.fontSize,
    fontFamily: theme.fonts.bold,
    textTransform: 'uppercase',
  },
}));

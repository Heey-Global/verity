import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  PULL_REQUEST_PHASES,
  currentProgressPhase,
  fixPrompt,
  reviewPrompt,
  progressPullRequestLabel,
  providerName,
  pullRequestPhases,
  pullRequestProgressStatus,
  type ProgressDetail,
  type ProgressGlyph,
  type ProgressNeed,
  type ProgressPhase,
  type ProgressPhaseId,
  type ProgressTone,
  type SessionProgressView,
} from '@verity/mobile';
import type { BranchPullRequest, UseBranches } from '../../hooks/useBranches';
import { CodeHostIcon } from '../CodeHostIcon';
import { Icon, type IconName } from '../Icon';
import { Sheet } from '../ui/Sheet';
import { SessionProgressDetails } from './SessionProgressDetails';
import { SessionBar } from '../ui/SessionBar';
import { Text } from '../ui/Text';
import { tint } from '../ui/tint';
import {
  useMergeAction,
  useMergeStates,
  type MergeHandler,
  type MergeStates,
} from './useMergeAction';

type Colors = ReturnType<typeof useUnistyles>['theme']['colors'];

const GLYPHS: Record<ProgressGlyph, IconName> = {
  plan: 'file-text',
  code: 'code',
  review: 'shield',
  ci: 'activity',
  merge: 'git-merge',
  release: 'package',
  closed: 'x-circle',
};

function toneColor(tone: ProgressTone, c: Colors): string {
  return tone === 'attention'
    ? c.attention
    : tone === 'success'
      ? c.success
      : tone === 'busy'
        ? c.action
        : c.textMuted;
}

function phaseColor(phase: ProgressPhase, c: Colors): string {
  switch (phase.state) {
    case 'done':
    case 'earlier-done':
      return c.success;
    case 'failed':
    case 'earlier-failed':
      return c.attention;
    case 'active':
      return c.signature;
    case 'waiting':
      return c.textFaint;
    default:
      return c.border;
  }
}

export interface SessionProgressActions {
  confirmHint(): Promise<boolean>;
  onMerge: MergeHandler;
  onRefresh(): void;
  onDismiss(pr: BranchPullRequest): void;
  onReviewMockups(): void;
  /** Hands a blocked pull request to the agent as a chat message; absent for
   *  someone who may only read the session. */
  onFix?: ((prompt: string) => Promise<boolean>) | undefined;
  codeHost: UseBranches['codeHost'];
  repositoryName?: string | undefined;
}

/**
 * The session's progress above the composer (docs/session-progress.md): the
 * lane shows what the agent is doing and carries no actions; the line above it
 * appears only when the person has to act or know something, most urgent first,
 * and holds every action — Merge included. A tapped step unfolds the bar upwards
 * to that step's details; the lane then works as tabs between the steps.
 */
export function SessionProgress({
  view,
  details,
  openStep = null,
  ...actions
}: SessionProgressActions & {
  view: SessionProgressView<BranchPullRequest>;
  /** Every step's details; without them the bar does not unfold. */
  details?: Record<ProgressPhaseId, ProgressDetail> | undefined;
  /** The step the bar first shows unfolded; folded by default. */
  openStep?: ProgressPhaseId | null;
}) {
  const { theme } = useUnistyles();
  const c = theme.colors;
  const [sheet, setSheet] = useState<'pulls' | 'needs' | null>(null);
  const [open, setOpen] = useState<ProgressPhaseId | null>(openStep);
  const selected = details && open ? view.phases.find((phase) => phase.id === open) : undefined;
  const states = useMergeStates();
  const needs = view.needs.filter(
    (need) => (need.kind !== 'fix' && need.kind !== 'review') || actions.onFix !== undefined,
  );
  const accent = view.tone === 'attention' ? c.attention : c.textMuted;
  const pulls = view.groups.reduce((sum, group) => sum + group.pullRequests.length, 0);
  const [first, ...rest] = needs;
  // A sheet whose contents drained (the last pull request hidden, the last other
  // need resolved) closes for good instead of reopening by itself later.
  const drained = (sheet === 'pulls' && pulls === 0) || (sheet === 'needs' && needs.length <= 1);
  useEffect(() => {
    if (drained) setSheet(null);
  }, [drained]);
  const glyph = view.tone === 'attention' ? 'alert-circle' : GLYPHS[view.glyph];
  return (
    <View>
      {first ? (
        <NeedLine
          key={needKey(first)}
          need={first}
          states={states}
          more={rest.length}
          onMore={() => setSheet('needs')}
          actions={actions}
        />
      ) : null}
      <SessionBar>
        <View style={styles.body}>
          {selected ? null : <LightTrail accent={accent} />}
          <Pressable
            style={styles.head}
            onPress={
              details ? () => setOpen(open ? null : currentProgressPhase(view.phases)) : undefined
            }
            disabled={!details}
            accessibilityRole={details ? 'button' : undefined}
            accessibilityState={details ? { expanded: selected !== undefined } : undefined}
            accessibilityLabel={`${view.title}${view.meta ? `, ${view.meta}` : ''}. ${view.phases
              .map((phase) => `${phase.label} ${phase.state.replace('earlier-', 'earlier ')}`)
              .join(', ')}${details ? (selected ? '. Hide progress' : '. Show progress') : ''}`}
          >
            <Icon name={glyph} size={16} color={accent} />
            <Text variant="bodySmall" style={styles.title} numberOfLines={1}>
              {view.title}
            </Text>
            <Text variant="footnote" tone="muted" numberOfLines={1} style={styles.flex}>
              {view.meta}
            </Text>
            {details ? (
              <Icon name={selected ? 'chevron-down' : 'chevron-up'} size={15} color={c.textMuted} />
            ) : null}
          </Pressable>
          {selected && details ? (
            <SessionProgressDetails
              phase={selected}
              detail={details[selected.id]}
              onOpenLink={(url) => openLink(url, actions.confirmHint)}
            />
          ) : null}
          {selected && pulls > 0 ? (
            <Pressable
              onPress={() => setSheet('pulls')}
              accessibilityRole="button"
              accessibilityLabel={`Show pull requests, ${String(pulls)}`}
              style={styles.pulls}
            >
              <Icon name="git-pull-request" size={13} color={c.textMuted} />
              <Text variant="footnote" tone="muted" numberOfLines={1} style={styles.flex}>
                {view.pullRequest
                  ? `${progressPullRequestLabel(view.pullRequest)} · ${view.pullRequest.title}`
                  : 'Pull requests'}
                {pulls > 1 ? ` · ${String(pulls)} total` : ''}
              </Text>
              <Icon name="chevron-right" size={14} color={c.textMuted} />
            </Pressable>
          ) : null}
          <Lane
            phases={view.phases}
            selected={selected?.id}
            onSelect={details ? setOpen : undefined}
          />
        </View>
      </SessionBar>
      <Sheet
        visible={sheet === 'pulls' && pulls > 0}
        title="Pull requests"
        onClose={() => setSheet(null)}
      >
        <View testID="pull-request-list">
          {view.groups.map((group) => (
            <View key={group.id} style={styles.group}>
              <Text variant="eyebrow" tone="muted">
                {group.title}
              </Text>
              {group.pullRequests.map((pr) => (
                <PullRequestRow
                  key={pr.url}
                  pullRequest={pr}
                  actions={actions}
                  onDismiss={
                    pr.phase !== 'open'
                      ? () =>
                          void actions.confirmHint().then((proceed) => {
                            if (proceed) actions.onDismiss(pr);
                          })
                      : undefined
                  }
                />
              ))}
            </View>
          ))}
        </View>
      </Sheet>
      <Sheet
        visible={sheet === 'needs' && needs.length > 1}
        title="For you"
        onClose={() => setSheet(null)}
      >
        {needs.map((need) => (
          <NeedRow
            key={needKey(need)}
            need={need}
            states={states}
            actions={actions}
            onDone={() => setSheet(null)}
          />
        ))}
      </Sheet>
    </View>
  );
}

function Lane({
  phases,
  compact = false,
  selected,
  onSelect,
}: {
  phases: ProgressPhase[];
  compact?: boolean;
  /** The unfolded step, set on a quiet fill. */
  selected?: ProgressPhaseId | undefined;
  /** Makes every step a tab that unfolds the bar to it. */
  onSelect?: ((id: ProgressPhaseId) => void) | undefined;
}) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.lane} testID={compact ? undefined : 'progress-lane'}>
      {phases.flatMap((phase) => {
        const color = phaseColor(phase, theme.colors);
        const faint = phase.state === 'skipped';
        const earlier = phase.state === 'earlier-done' || phase.state === 'earlier-failed';
        const emphasized = phase.state === 'active' || phase.state === 'failed';
        const isSelected = phase.id === selected;
        const strong = emphasized || isSelected || phase.state === 'ready';
        const content = (
          <>
            <View
              testID={`progress-segment-${phase.id}`}
              style={[styles.segment, { backgroundColor: color }, earlier && styles.earlier]}
            />
            <Text
              variant="footnote"
              numberOfLines={1}
              style={[
                strong ? styles.strong : null,
                {
                  color: emphasized
                    ? color
                    : isSelected || phase.state === 'done'
                      ? theme.colors.text
                      : theme.colors.textMuted,
                },
              ]}
            >
              {phase.label}
            </Text>
          </>
        );
        const style = [styles.step, faint && styles.skipped, isSelected && styles.selected];
        const step = onSelect ? (
          <Pressable
            key={phase.id}
            style={style}
            onPress={() => onSelect(phase.id)}
            hitSlop={{ top: 8, bottom: 8 }}
            accessibilityRole="tab"
            accessibilityState={{ selected: isSelected }}
            accessibilityLabel={`${phase.label}, ${phase.state.replace('earlier-', 'earlier ')}`}
          >
            {content}
          </Pressable>
        ) : (
          <View key={phase.id} style={style}>
            {content}
          </View>
        );
        return !compact && phase.id === PULL_REQUEST_PHASES[0]
          ? [<View key="divider" style={styles.divider} />, step]
          : [step];
      })}
    </View>
  );
}

/** Every link to the code host goes through the same hint first. */
function openLink(url: string, confirmHint: () => Promise<boolean>) {
  void confirmHint().then((proceed) => {
    if (proceed) void Linking.openURL(url).catch(() => undefined);
  });
}

function openPullRequest(pr: BranchPullRequest, confirmHint: () => Promise<boolean>) {
  openLink(pr.url, confirmHint);
}

function PullRequestRow({
  pullRequest: pr,
  actions,
  onDismiss,
}: {
  pullRequest: BranchPullRequest;
  actions: SessionProgressActions;
  onDismiss: (() => void) | undefined;
}) {
  const { theme } = useUnistyles();
  const status = pullRequestProgressStatus(pr);
  const provider =
    (pr.repository ? pr.repository.codeHost : actions.codeHost)?.provider ?? 'github';
  const label = progressPullRequestLabel(pr);
  return (
    <View style={styles.card}>
      <Pressable
        onPress={() => openPullRequest(pr, actions.confirmHint)}
        accessibilityRole="link"
        accessibilityLabel={`Open ${label} on ${providerName(provider)}: ${status.text}`}
        style={styles.cardBody}
      >
        <View style={styles.row}>
          <Text variant="row" numberOfLines={1} style={styles.flex}>
            {pr.title}
          </Text>
          <Text variant="footnote" style={{ color: toneColor(status.tone, theme.colors) }}>
            {status.text}
          </Text>
        </View>
        <View style={styles.row}>
          <CodeHostIcon provider={provider} size={13} color={theme.colors.textMuted} />
          <Text variant="footnote" tone="muted" style={styles.flex}>
            {pr.repository?.name ?? actions.repositoryName ?? 'PR'} #{pr.number}
            {pr.phase === 'open' ? '' : ` · ${pr.phase}`}
          </Text>
        </View>
        <Lane compact phases={pullRequestPhases(pr)} />
      </Pressable>
      {onDismiss ? (
        <Pressable
          onPress={onDismiss}
          hitSlop={8}
          style={styles.dismiss}
          accessibilityRole="button"
          accessibilityLabel={`Hide pull request ${label}`}
        >
          <Icon name="x" size={16} color={theme.colors.textFaint} />
        </Pressable>
      ) : null}
    </View>
  );
}

interface NeedText {
  icon: IconName;
  tone: ProgressTone;
  title: string;
  note: string;
}

function needText(need: ProgressNeed<BranchPullRequest>): NeedText {
  switch (need.kind) {
    case 'release':
      return {
        icon: 'alert-circle',
        tone: 'attention',
        title: `${progressPullRequestLabel(need.pullRequest)} · Release failed`,
        note: `${String(need.pullRequest.checks.failed)}/${String(need.pullRequest.checks.total)} Actions failed`,
      };
    case 'mockups':
      return { icon: 'image', tone: 'busy', title: need.title, note: need.subtitle };
    case 'merge': {
      // Also held merges: never "Ready to merge" beside Refresh or Blocked.
      const status = pullRequestProgressStatus(need.pullRequest);
      return {
        icon: 'git-merge',
        tone: status.tone,
        title: `${progressPullRequestLabel(need.pullRequest)} · ${status.text}`,
        note: need.pullRequest.title,
      };
    }
    case 'review':
      return {
        icon: 'shield',
        tone: 'attention',
        title: `${progressPullRequestLabel(need.pullRequest)} · Review missing`,
        note: 'Newest commit has no Verity review',
      };
    case 'fix':
      return {
        icon: 'alert-circle',
        tone: 'attention',
        title: `${progressPullRequestLabel(need.pullRequest)} · ${need.reason === 'conflict' ? 'Merge conflict' : 'CI failed'}`,
        note: need.pullRequest.title,
      };
  }
}

function needKey(need: ProgressNeed<BranchPullRequest>): string {
  return need.kind === 'mockups' ? 'mockups' : `${need.kind}:${need.pullRequest.url}`;
}

function NeedLine({
  need,
  more,
  onMore,
  actions,
  states,
}: {
  states: MergeStates;
  need: ProgressNeed<BranchPullRequest>;
  more: number;
  onMore(): void;
  actions: SessionProgressActions;
}) {
  const { theme } = useUnistyles();
  const text = needText(need);
  return (
    <View style={[styles.need, need.kind === 'release' && styles.needAlert]}>
      <Pressable
        onPress={more > 0 ? onMore : undefined}
        disabled={more === 0}
        accessibilityRole={more > 0 ? 'button' : undefined}
        accessibilityLabel={`${text.title}. ${text.note}${more > 0 ? `. ${String(more)} more for you` : ''}`}
        style={styles.needText}
      >
        <Icon name={text.icon} size={14} color={toneColor(text.tone, theme.colors)} />
        <Text variant="footnote" style={styles.strong} numberOfLines={1}>
          {text.title}
        </Text>
        <Text variant="footnote" tone="muted" numberOfLines={1} style={styles.flex}>
          {text.note}
        </Text>
        {more > 0 ? (
          <View style={styles.more}>
            <Text variant="footnote" tone="muted">
              +{more}
            </Text>
          </View>
        ) : null}
      </Pressable>
      <NeedButton need={need} actions={actions} states={states} />
    </View>
  );
}

function NeedRow({
  need,
  actions,
  states,
  onDone,
}: {
  states: MergeStates;
  need: ProgressNeed<BranchPullRequest>;
  actions: SessionProgressActions;
  onDone(): void;
}) {
  const { theme } = useUnistyles();
  const text = needText(need);
  return (
    <View style={[styles.card, styles.row]}>
      <Icon name={text.icon} size={16} color={toneColor(text.tone, theme.colors)} />
      <View style={styles.flex}>
        <Text variant="row" numberOfLines={1}>
          {text.title}
        </Text>
        <Text variant="footnote" tone="muted" numberOfLines={2}>
          {text.note}
        </Text>
      </View>
      <NeedButton need={need} actions={actions} states={states} onDone={onDone} />
    </View>
  );
}

function NeedButton({
  need,
  actions,
  states,
  onDone,
}: {
  states: MergeStates;
  need: ProgressNeed<BranchPullRequest>;
  actions: SessionProgressActions;
  onDone?: () => void;
}) {
  if (need.kind === 'merge')
    return <MergeButton pullRequest={need.pullRequest} actions={actions} states={states} />;
  const after = (run: () => void) => () => {
    onDone?.();
    run();
  };
  if (need.kind === 'mockups')
    return <ActionButton label="Review" filled="action" onPress={after(actions.onReviewMockups)} />;
  if (need.kind === 'release')
    return (
      <ActionButton
        label="View"
        accessibilityLabel={`View pull request ${progressPullRequestLabel(need.pullRequest)} and its failed Actions`}
        onPress={after(() => openPullRequest(need.pullRequest, actions.confirmHint))}
      />
    );
  if (need.kind === 'review')
    return (
      <AskAgentButton
        pullRequest={need.pullRequest}
        label="Request review"
        sentLabel="Requested"
        accessibilityLabel={`Ask the agent to review ${progressPullRequestLabel(need.pullRequest)}`}
        sentAccessibilityLabel={`The agent was asked to review ${progressPullRequestLabel(need.pullRequest)}`}
        prompt={reviewPrompt(need.pullRequest)}
        actions={actions}
        states={states}
        onDone={onDone}
      />
    );
  const label = progressPullRequestLabel(need.pullRequest);
  return (
    <AskAgentButton
      pullRequest={need.pullRequest}
      label="Fix"
      sentLabel="Sent"
      accessibilityLabel={`Ask the agent to fix ${label}`}
      sentAccessibilityLabel={`The agent was asked to fix ${label}`}
      prompt={fixPrompt(need.pullRequest, need.reason)}
      actions={actions}
      states={states}
      onDone={onDone}
    />
  );
}

/** The state of a blocked pull request the agent was asked about: a new head
 *  or another result asks again, the same one does not. */
function fixState(pr: BranchPullRequest): string {
  return [pr.headSha ?? pr.updatedAt ?? '', pr.pipeline, pr.mergeState ?? ''].join(':');
}

/** Hands a pull request to the agent as a fixed chat message, once per state. */
function AskAgentButton({
  pullRequest: pr,
  label,
  sentLabel,
  accessibilityLabel,
  sentAccessibilityLabel,
  prompt,
  actions,
  states,
  onDone,
}: {
  pullRequest: BranchPullRequest;
  label: string;
  sentLabel: string;
  accessibilityLabel: string;
  sentAccessibilityLabel: string;
  prompt: string;
  actions: SessionProgressActions;
  states: MergeStates;
  onDone?: (() => void) | undefined;
}) {
  const sent = states.entry(pr.url).fixSentFor === fixState(pr);
  return (
    <ActionButton
      label={sent ? sentLabel : label}
      disabled={sent}
      accessibilityLabel={sent ? sentAccessibilityLabel : accessibilityLabel}
      onPress={() => {
        if (sent || actions.onFix === undefined) return;
        const { onFix } = actions;
        // Marked before the hint resolves, so a second tap cannot send it twice.
        states.update(pr.url, { fixSentFor: fixState(pr) });
        // A message that did not go out may be sent again.
        const retry = () => states.update(pr.url, { fixSentFor: undefined });
        void actions.confirmHint().then((proceed) => {
          if (!proceed) return retry();
          onDone?.();
          return onFix(prompt).then((delivered) => {
            if (!delivered) retry();
          }, retry);
        }, retry);
      }}
    />
  );
}

function MergeButton({
  pullRequest,
  actions,
  states,
}: {
  states: MergeStates;
  pullRequest: BranchPullRequest;
  actions: SessionProgressActions;
}) {
  const merge = useMergeAction({
    states,
    pullRequest,
    repositoryName: actions.repositoryName,
    onMerge: actions.onMerge,
    onRefresh: actions.onRefresh,
    confirmHint: actions.confirmHint,
  });
  const { button } = merge;
  // The reason gets a line of its own under the title (the row wraps), so it never
  // squeezes the title beside the button.
  return (
    <>
      <ActionButton
        label={'label' in button ? button.label : ''}
        filled={button.kind === 'merge' || button.kind === 'merging' ? 'success' : undefined}
        icon={button.kind === 'merge' ? 'git-merge' : undefined}
        busy={button.kind === 'merging'}
        disabled={!merge.enabled && button.kind !== 'refresh'}
        accessibilityLabel={merge.accessibilityLabel}
        onPress={merge.press}
      />
      {merge.error ? (
        <Text
          variant="footnote"
          tone={merge.retryable ? 'muted' : 'attention'}
          numberOfLines={merge.retryable ? 2 : undefined}
          style={styles.mergeError}
        >
          {merge.error}
        </Text>
      ) : null}
    </>
  );
}

function ActionButton({
  label,
  filled,
  icon,
  busy = false,
  disabled = false,
  accessibilityLabel,
  onPress,
}: {
  label: string;
  filled?: 'success' | 'action' | undefined;
  icon?: IconName | undefined;
  busy?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  onPress(): void;
}) {
  const { theme } = useUnistyles();
  const color = filled
    ? theme.colors.onAction
    : disabled
      ? theme.colors.textMuted
      : theme.colors.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, busy }}
      style={({ pressed }) => [
        styles.button,
        filled ? { backgroundColor: theme.colors[filled] } : styles.outline,
        pressed && !disabled ? styles.pressed : null,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={theme.colors.onAction} />
      ) : (
        <>
          {icon ? <Icon name={icon} size={12} color={color} /> : null}
          <Text variant="footnote" style={[styles.strong, { color }]} numberOfLines={1}>
            {label}
          </Text>
        </>
      )}
    </Pressable>
  );
}

/** Decorative light trails behind the right of the bar, away from the copy. */
function LightTrail({ accent }: { accent: string }) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.trail} pointerEvents="none">
      <Svg width="100%" height="100%" viewBox="0 0 360 120" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="session-progress-trail" x1="0%" x2="100%" y1="0%" y2="0%">
            <Stop offset="0" stopColor={accent} stopOpacity={0} />
            <Stop offset="60%" stopColor={accent} stopOpacity={0.55} />
            <Stop offset="100%" stopColor={theme.colors.textMuted} stopOpacity={0.42} />
          </LinearGradient>
        </Defs>
        {Array.from({ length: 18 }, (_, i) => (
          <Path
            key={i}
            d={`M170 ${String(60 - i)} C245 ${String(55 - i * 4)} 282 ${String(-30 + i * 7)} 374 ${String(20 - i * 3)}`}
            stroke="url(#session-progress-trail)"
            strokeWidth={0.85}
            opacity={0.12 + i * 0.016}
            fill="none"
          />
        ))}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: {
    flex: 1,
    minHeight: 72,
    paddingHorizontal: theme.spacing.sm + theme.spacing.xxs,
  },
  trail: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 },
  head: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xs + theme.spacing.xxs,
  },
  title: { fontFamily: theme.fonts.semibold },
  flex: { flex: 1 },
  strong: { fontFamily: theme.fonts.bold },
  lane: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.spacing.xxs + 1,
    paddingBottom: theme.spacing.xs,
  },
  step: {
    flex: 1,
    alignItems: 'center',
    gap: theme.spacing.xxs + 1,
    paddingTop: theme.spacing.xs,
    paddingBottom: theme.spacing.xxs,
    paddingHorizontal: theme.spacing.xxs,
    borderRadius: theme.radius.sm,
  },
  selected: { backgroundColor: tint(theme.colors.text, 'neutral') },
  pulls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xs + theme.spacing.xxs,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.xs,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  segment: { height: 3, width: '100%', borderRadius: theme.radius.sm },
  earlier: { opacity: 0.35 },
  skipped: { opacity: 0.42 },
  divider: {
    width: 1,
    height: 16,
    marginTop: 0,
    marginHorizontal: theme.spacing.xxs + 1,
    backgroundColor: theme.colors.border,
  },
  need: {
    marginHorizontal: theme.spacing.md,
    marginTop: theme.spacing.sm,
    marginBottom: -theme.spacing.xs,
    minHeight: 40,
    paddingLeft: theme.spacing.md,
    paddingRight: theme.spacing.xs + theme.spacing.xxs,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    // A wrapping row places its lines by alignContent, which starts at the top; without
    // this the button sits high whenever the row is taller than its content.
    alignContent: 'center',
    gap: theme.spacing.sm,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  needAlert: { borderColor: theme.colors.attention },
  needText: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xs + theme.spacing.xxs,
  },
  more: {
    paddingHorizontal: theme.spacing.xs + theme.spacing.xxs,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.border,
  },
  button: {
    height: 28,
    minWidth: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.xs,
    paddingHorizontal: theme.spacing.sm + theme.spacing.xxs,
    borderRadius: theme.radius.md,
  },
  outline: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: tint(theme.colors.text, 'neutral'),
  },
  pressed: { opacity: 0.8 },
  mergeError: { flexBasis: '100%', paddingBottom: theme.spacing.xs },
  group: { paddingTop: theme.spacing.sm, gap: theme.spacing.xxs },
  card: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.spacing.sm,
    paddingVertical: theme.spacing.md,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  cardBody: { flex: 1, gap: theme.spacing.xs + theme.spacing.xxs },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xs + theme.spacing.xxs },
  dismiss: { width: 32, alignItems: 'flex-end', justifyContent: 'center' },
}));

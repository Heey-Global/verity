import { planDecisionAnswers, planProposalContent, planProposalCounts } from '@verity/mobile';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Pressable, View, useWindowDimensions } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { approvalLeading } from './approval/approvalLeading';
import { Icon } from './Icon';
import { ApprovalCard, OptionList, Text, type ApprovalAction } from './ui';

/** The card never takes more than this share of the visible window (above an
 *  open keyboard): whatever the plan holds, its actions and the composer below
 *  stay on screen. */
export const PINNED_PLAN_MAX_HEIGHT_SHARE = 0.55;

type Decision = ReturnType<typeof planProposalContent>['decisions'][number];

/** Each decision starts on its recommendation, so accepting them all is one tap. */
function initialAnswers(decisions: readonly Decision[]): (string | undefined)[] {
  return decisions.map((decision) =>
    decision.recommended !== undefined && decision.options.includes(decision.recommended)
      ? decision.recommended
      : undefined,
  );
}

/** The current proposal stays beside the input, where its decision is made. */
export function PinnedPlan({
  markdown,
  revision,
  sendNonce,
  updated,
  deciding,
  disabled,
  error,
  renderMarkdown,
  keyboardHeight = null,
  onDismiss,
  onImplement,
  onAnswerDecision,
}: {
  markdown: string;
  revision: number | undefined;
  sendNonce: number;
  updated: boolean;
  deciding: boolean;
  disabled: boolean;
  error: string | undefined;
  renderMarkdown(markdown: string): ReactNode;
  /** Height of the open software keyboard, which covers part of the window.
   *  The app's keyboard controller keeps the window at full height on iOS and
   *  Android, so this is subtracted once from the window height. */
  keyboardHeight?: number | null;
  onDismiss(): void;
  onImplement(): void;
  /** Sends the answers to the open decisions as one chat message; the agent
   *  then presents the plan revised without them. */
  onAnswerDecision(answer: string): void;
}) {
  const content = planProposalContent(markdown);
  const { decisions } = content;
  const [details, setDetails] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [stepsShown, setStepsShown] = useState(false);
  const [current, setCurrent] = useState(0);
  const [answers, setAnswers] = useState(() => initialAnswers(decisions));
  const [screenReader, setScreenReader] = useState(false);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => {
      if (active) setScreenReader(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', setScreenReader);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  const previousSend = useRef(sendNonce);
  useEffect(() => {
    // A new proposal asks its own questions: earlier selections do not carry over.
    setExpanded(true);
    setDetails(false);
    setStepsShown(false);
    setCurrent(0);
    setAnswers(initialAnswers(planProposalContent(markdown).decisions));
  }, [markdown, revision]);
  useEffect(() => {
    if (previousSend.current !== sendNonce) {
      previousSend.current = sendNonce;
      setExpanded(false);
      setDetails(false);
    }
  }, [sendNonce]);
  const { height } = useWindowDimensions();
  const { theme } = useUnistyles();
  const blocked = deciding || disabled;
  // A plan with open decisions cannot be implemented: the server refuses it too.
  const undecided = decisions.length;
  const answerable = decisions.flatMap((decision, index) =>
    decision.options.length > 0
      ? [
          {
            decision,
            // Until the reset effect runs, a new proposal still sees the old selection.
            option: decision.options.includes(answers[index] ?? '') ? answers[index] : undefined,
          },
        ]
      : [],
  );
  const chosen = answerable.flatMap(({ decision, option }) =>
    option === undefined ? [] : [{ decision, option }],
  );
  const complete = chosen.length > 0 && chosen.length === answerable.length;
  // A decision without options is answered in the chat, not by Send.
  const chatOnly = undecided - answerable.length;
  const index = Math.min(current, Math.max(undecided - 1, 0));
  const decision = decisions[index];

  const select = (option: string) => {
    setAnswers((previous) => previous.map((answer, at) => (at === index ? option : answer)));
    // With a screen reader, moving on would drop focus onto a removed radio and
    // hide the confirmation that the choice registered: Next stays explicit.
    if (!screenReader && index < undecided - 1) setCurrent(index + 1);
  };

  const summary = (
    <>
      {content.steps.map((step, at) => {
        const title = /^\*\*(.+?)\*\*/.exec(step)?.[1] ?? step.split(/\s+[—–]\s+/)[0];
        return (
          <View key={at} style={styles.step}>
            {/* Level with the first line of its step, however many lines the step takes. */}
            <Text variant="bodySmall" tone="muted" style={styles.number}>
              {`${String(at + 1)}.`}
            </Text>
            <Text variant="bodySmall" style={styles.stepText}>
              {title}
            </Text>
          </View>
        );
      })}
      {content.mockups.length > 0 ? (
        <>
          <Text variant="label" style={styles.sectionLabel}>
            Mockups
          </Text>
          {content.mockups.map((mockup, at) => (
            <View key={at} style={styles.step}>
              <Icon name="image" size={12} color={theme.colors.textMuted} />
              <Text variant="footnote" tone="muted" style={styles.stepText}>
                {mockup}
              </Text>
            </View>
          ))}
        </>
      ) : null}
      {content.criteria.length > 0 ? (
        <>
          <Text variant="label" style={styles.sectionLabel}>
            Acceptance criteria
          </Text>
          {content.criteria.map((criterion, at) => (
            <View key={at} style={styles.step}>
              <Icon name="circle" size={12} color={theme.colors.textMuted} />
              <Text variant="footnote" tone="muted" style={styles.stepText}>
                {criterion}
              </Text>
            </View>
          ))}
        </>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Show full plan"
        onPress={() => setDetails(true)}
      >
        <Text variant="subtitle" tone="action">
          Show full plan
        </Text>
      </Pressable>
    </>
  );

  const stepCount = `${String(content.steps.length)} ${content.steps.length === 1 ? 'step' : 'steps'}`;
  const actions: ApprovalAction[] = [
    { label: 'Cancel plan', disabled: blocked, onPress: onDismiss },
    undecided > 0
      ? {
          label: `${expanded ? 'Send' : 'Show'} answers (${String(chosen.length)})`,
          variant: 'primary',
          // Collapsed, the button only opens the card; say so to screen readers.
          accessibilityLabel: expanded ? 'Send answers' : 'Show answers',
          accessibilityHint: expanded
            ? 'The agent revises the plan from your answers.'
            : 'Opens the plan to review your answers before sending.',
          disabled: blocked || (expanded && !complete),
          onPress: () => {
            // Collapsed, the answers are out of sight: show them before sending.
            if (!expanded) {
              setExpanded(true);
              return;
            }
            onAnswerDecision(planDecisionAnswers(chosen));
            // The agent now revises the plan: get out of the transcript's way the
            // way a composer send does. The answers are not a composer send, so
            // `sendNonce` never changes for them; the revision reopens the card.
            setExpanded(false);
            setDetails(false);
          },
        }
      : {
          label: 'Implement',
          variant: 'primary',
          icon: 'check',
          accessibilityLabel: 'Implement plan',
          disabled: blocked,
          onPress: onImplement,
        },
  ];

  return (
    <View style={styles.pinned}>
      <ApprovalCard
        testID="pinned-plan"
        pinned
        maxHeight={Math.round(
          Math.max(height - (keyboardHeight ?? 0), 0) * PINNED_PLAN_MAX_HEIGHT_SHARE,
        )}
        leading={approvalLeading('verity_present_plan')}
        title={content.title}
        subtitle={
          expanded
            ? `Plan · ${planProposalCounts(markdown)}`
            : undecided > 0
              ? `Plan · ${String(undecided)} ${undecided === 1 ? 'decision' : 'decisions'}`
              : `Plan · ${stepCount}`
        }
        status={
          updated
            ? { intent: 'action', label: 'Updated' }
            : undecided > 0
              ? { intent: 'needsSetup', label: 'Decision required' }
              : { intent: 'action', label: 'Ready for review' }
        }
        toggleNoun="plan"
        expanded={expanded}
        onExpandedChange={setExpanded}
        actions={actions}
        footer={
          <>
            {error !== undefined ? (
              <Text variant="footnote" tone="attention">
                {error}
              </Text>
            ) : null}
            {undecided > 0 && expanded && answerable.length > 0 && !complete ? (
              <Text variant="footnote" tone="muted">
                Choose an answer for each decision to send them.
              </Text>
            ) : null}
            {expanded && chatOnly > 0 && answerable.length > 0 ? (
              <Text variant="footnote" tone="muted">
                {chatOnly === 1
                  ? 'One decision has no options: answer it in the chat.'
                  : `${String(chatOnly)} decisions have no options: answer them in the chat.`}
              </Text>
            ) : null}
          </>
        }
      >
        {details ? (
          <>
            {renderMarkdown(markdown)}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Hide full plan"
              onPress={() => setDetails(false)}
            >
              <Text variant="subtitle" tone="action">
                Hide full plan
              </Text>
            </Pressable>
          </>
        ) : (
          <View style={styles.summary}>
            {undecided > 0 && !stepsShown ? (
              // Open decisions come first: the steps wait behind one tap.
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Show plan steps"
                onPress={() => setStepsShown(true)}
              >
                <Text variant="subtitle" tone="action">
                  {`Show plan · ${stepCount}`}
                </Text>
              </Pressable>
            ) : (
              summary
            )}
          </View>
        )}
        {decision !== undefined ? (
          <View style={styles.decision}>
            <View style={styles.decisionHead}>
              <Text variant="label">{`Decision ${String(index + 1)} of ${String(undecided)}`}</Text>
              <View style={styles.progress} testID="decision-progress">
                {decisions.map((_, at) => (
                  <View
                    key={at}
                    style={[
                      styles.progressDot,
                      // Done means passed and answered: one skipped with Next stays open.
                      at < index &&
                        answerable.some(
                          (entry) => entry.decision === decisions[at] && entry.option !== undefined,
                        ) &&
                        styles.progressDone,
                      at === index && styles.progressCurrent,
                    ]}
                  />
                ))}
              </View>
            </View>
            <Text variant="row">{decision.question}</Text>
            {decision.options.length > 0 ? (
              <OptionList
                accessibilityLabel={decision.question}
                options={decision.options}
                selected={answers[index]}
                recommended={decision.recommended}
                disabled={blocked}
                onSelect={select}
              />
            ) : (
              <Text variant="footnote" tone="muted">
                Answer in the chat.
              </Text>
            )}
            {undecided > 1 ? (
              <View style={styles.stepNav}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Previous decision"
                  accessibilityState={{ disabled: index === 0 }}
                  disabled={index === 0}
                  onPress={() => setCurrent(index - 1)}
                  style={[styles.navButton, index === 0 && styles.navDisabled]}
                >
                  <Icon name="chevron-left" size={16} color={theme.colors.textMuted} />
                  <Text variant="subtitle">Back</Text>
                </Pressable>
                {index < undecided - 1 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Next decision"
                    onPress={() => setCurrent(index + 1)}
                    style={styles.navButton}
                  >
                    <Text variant="subtitle">Next</Text>
                    <Icon name="chevron-right" size={16} color={theme.colors.textMuted} />
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}
      </ApprovalCard>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Inset from the column edges and the composer, as the other pinned cards.
  pinned: { marginHorizontal: theme.spacing.md, marginBottom: theme.spacing.sm },
  summary: { gap: theme.spacing.sm },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing.sm },
  number: { minWidth: 20, textAlign: 'right' },
  stepText: { flex: 1 },
  sectionLabel: { marginTop: theme.spacing.xs },
  decision: {
    gap: theme.spacing.md,
    paddingTop: theme.spacing.lg,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  decisionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  progress: { flexDirection: 'row', gap: theme.spacing.xs },
  progressDot: {
    width: 6,
    height: 6,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.border,
  },
  progressDone: { backgroundColor: theme.colors.action },
  progressCurrent: { width: 16, backgroundColor: theme.colors.action },
  stepNav: { flexDirection: 'row', justifyContent: 'space-between' },
  navButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xxs,
    paddingVertical: theme.spacing.xs,
  },
  navDisabled: { opacity: 0.4 },
}));

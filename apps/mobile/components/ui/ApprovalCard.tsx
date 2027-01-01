import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '../Icon';
import { Text } from './Text';
import { Button } from './Button';
import { Card, CardHead, type Leading } from './Card';
import { PinnedScroll } from './PinnedScroll';
import { StatusTag, type StatusIntent } from './Status';

export const RegisterPinnedApproval = createContext<(() => () => void) | undefined>(undefined);
export const ApprovalHeight = createContext<number | undefined>(undefined);

/** One decision on an approval card. The last one in a row is the main action. */
export interface ApprovalAction {
  label: string;
  onPress: () => void;
  /** `primary` for the action the card asks for; `answer` marks the wider session grant. */
  variant?: 'primary' | 'secondary' | 'destructive' | 'answer';
  icon?: IconName;
  disabled?: boolean;
  loading?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  onPressIn?: (timestamp: number) => void;
}

/** The answers to an access request, identical on every card. */
export type AccessChoice = 'deny' | 'once' | 'session' | 'project';

/**
 * An access request decided with the fixed three answers: Deny (this request
 * only), Allow once (exactly one use) and a wider answer. That is Allow for this
 * session (the same access for the requesting session until it ends), or, for a
 * request that only exists project-wide (network targets), Allow for this project
 * (a standing rule until someone removes it). A card passes what each answer does,
 * never its own labels, icons or order.
 */
export interface AccessDecision {
  onDecide: (choice: AccessChoice) => void;
  /** The third answer: the session (default) or, for project-wide access, the project. */
  wider?: 'session' | 'project' | undefined;
  /** No decision possible: missing right, request gone, nothing bound to a session. */
  disabled?: boolean;
  /** Only Deny stays possible: the app cannot read what allowing would hand over. */
  allowDisabled?: boolean;
  /** Nothing to bind a session grant to: "Allow for this session" stays visible but off. */
  sessionDisabled?: boolean;
  /** The answer that is being sent; every button is locked meanwhile. */
  pending?: AccessChoice | undefined;
  /** Read after the wider answer: what that grant covers. */
  widerHint?: string | undefined;
  onPressIn?: (timestamp: number) => void;
}

export const ACCESS_LABELS: Record<AccessChoice, string> = {
  deny: 'Deny',
  once: 'Allow once',
  session: 'Allow for this session',
  project: 'Allow for this project',
};

/** How a decided access request reads in the history. */
export const ACCESS_OUTCOMES: Record<AccessChoice, { intent: StatusIntent; label: string }> = {
  deny: { intent: 'needsSetup', label: 'Denied' },
  once: { intent: 'ready', label: 'Allowed once' },
  session: { intent: 'action', label: 'Allowed this session' },
  project: { intent: 'action', label: 'Allowed for this project' },
};

/**
 * Every approval looks the same (docs/design-system.md § 5.11): what it is about
 * in the head — the subject's icon with the request's state as its mark, a title
 * in plain words, one line of context, the status — then what approving does,
 * then the decisions, the main one last on the right.
 *
 * Pinned above the composer the card is bounded in height: the head and the
 * decisions stay in view, and everything between them scrolls inside the card.
 * A tap on the head folds the card to its head and decisions, so the
 * transcript behind it can be read without answering first.
 *
 * The content is the caller's — an `ApprovalFlow`, readable fields, an
 * explanation — but the frame, the head and the decision row are only drawn
 * here, so no card words its buttons in a layout of its own.
 */
export function ApprovalCard({
  leading,
  title,
  subtitle,
  status,
  attention = true,
  pinned = false,
  maxHeight,
  historySummary,
  collapsible = pinned || historySummary !== undefined,
  expanded: controlledExpanded,
  onExpandedChange,
  onDismiss,
  dismissLabel = 'Hide request. It stays open in the chat.',
  toggleNoun = 'request',
  alertLabel,
  actions = [],
  moreActions = [],
  access,
  footer,
  testID,
  bodyTestID,
  children,
}: {
  leading: Leading;
  title: string;
  subtitle?: string | undefined;
  status?: { intent: StatusIntent; label: string } | undefined;
  /** Draws the attention border; off once the request is decided. */
  attention?: boolean;
  /** Above the composer, as opposed to the copy in the transcript. */
  pinned?: boolean;
  /** A bound of the caller's instead of the pinned share of the column. */
  maxHeight?: number | undefined;
  /** Folds on a tap on the head. On by default for a pinned card. */
  collapsible?: boolean;
  /** A decided request starts folded. Its summary and header share one touch target. */
  historySummary?: string | undefined;
  /** For a caller that folds the card itself (the plan card after a send). */
  expanded?: boolean | undefined;
  onExpandedChange?: ((expanded: boolean) => void) | undefined;
  onDismiss?: (() => void) | undefined;
  dismissLabel?: string;
  /** What the fold toggle names to a screen reader: "Collapse request". */
  toggleNoun?: string;
  /** Announced when the card appears, so the request is heard before its buttons. */
  alertLabel?: string | undefined;
  /** The decisions, main one last. */
  actions?: readonly ApprovalAction[];
  /** A second row for wider grants ("Allow this session"), under the main decisions. */
  moreActions?: readonly ApprovalAction[];
  /** An access request: the fixed three answers replace `moreActions`; `actions` stays
   *  only for housekeeping such as a refresh and must never answer the request. */
  access?: AccessDecision | undefined;
  /** Kept outside the scrolling part and shown even when folded: a warning that
   *  belongs next to its button, or an error from the last decision. */
  footer?: ReactNode;
  testID?: string | undefined;
  bodyTestID?: string | undefined;
  children?: ReactNode;
}) {
  const register = useContext(RegisterPinnedApproval);
  useLayoutEffect(() => (pinned ? register?.() : undefined), [pinned, register]);
  const stackHeight = useContext(ApprovalHeight);
  const [ownExpanded, setOwnExpanded] = useState(historySummary === undefined);
  const expanded = controlledExpanded ?? ownExpanded;
  const toggle = () => {
    setOwnExpanded(!expanded);
    onExpandedChange?.(!expanded);
  };
  const body =
    children === undefined || children === null || (collapsible && !expanded) ? null : pinned ? (
      <PinnedScroll testID={bodyTestID}>{children}</PinnedScroll>
    ) : (
      <View style={styles.body} testID={bodyTestID}>
        {children}
      </View>
    );
  return (
    <Card
      stacked
      attention={attention}
      pinned={pinned}
      maxHeight={maxHeight ?? (pinned ? stackHeight : undefined)}
      testID={testID}
    >
      <View
        accessibilityRole={alertLabel !== undefined ? 'alert' : undefined}
        accessibilityLabel={alertLabel}
      >
        <CardHead
          leading={leading}
          title={title}
          foldedSummary={expanded ? undefined : historySummary}
          subtitle={expanded ? subtitle : historySummary === undefined ? subtitle : undefined}
          wrapTitle
          trailing={status ? <StatusTag intent={status.intent} label={status.label} /> : undefined}
          onDismiss={onDismiss}
          dismissLabel={dismissLabel}
          {...(collapsible
            ? {
                expanded,
                onPress: toggle,
                accessibilityLabel: `${expanded ? 'Collapse' : 'Expand'} ${toggleNoun}${historySummary === undefined ? '' : ', ' + [status?.label, historySummary].filter(Boolean).join(', ')}`,
              }
            : {})}
        />
      </View>
      {body}
      {footer}
      {access ? (
        <>
          {/* Housekeeping such as a refresh, never another answer to the request. */}
          <ActionRow actions={actions} />
          <AccessActions decision={access} />
        </>
      ) : (
        <>
          <ActionRow actions={actions} />
          <ActionRow actions={moreActions} />
        </>
      )}
    </Card>
  );
}

/** One line on what approving does, or what it leaves alone, on the card's quiet ground. */
export function ApprovalNote({
  icon = 'info',
  children,
}: {
  icon?: IconName;
  children: ReactNode;
}) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.note}>
      <Icon name={icon} size={16} color={theme.colors.textMuted} />
      <Text variant="subtitle" tone="default" style={styles.noteText}>
        {children}
      </Text>
    </View>
  );
}

/** How long a tap may wait for the parent to mark it as pending. */
const UNSENT_ANSWER_MS = 1_000;

function AccessActions({ decision }: { decision: AccessDecision }) {
  // A second tap can land before the parent marks the first as pending; the ref keeps
  // it from sending a second, possibly wider, answer. The end of a sent answer (it
  // failed and the card is still open) frees the buttons again. So does an answer the
  // parent never started sending: otherwise the card looks usable but ignores every tap.
  const sent = useRef(false);
  const wasPending = useRef(false);
  const unsent = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(unsent.current), []);
  if (decision.pending !== undefined) wasPending.current = true;
  else if (wasPending.current) {
    wasPending.current = false;
    sent.current = false;
  }
  const locked = decision.disabled === true || decision.pending !== undefined;
  const wider = decision.wider ?? 'session';
  const action = (choice: AccessChoice): ApprovalAction => ({
    label: ACCESS_LABELS[choice],
    icon: choice === 'deny' ? 'x' : choice === 'once' ? 'check' : 'check-circle',
    variant: choice === 'once' ? 'primary' : choice === 'deny' ? 'secondary' : 'answer',
    disabled:
      (locked && decision.pending !== choice) ||
      (choice !== 'deny' && decision.allowDisabled === true) ||
      (choice === 'session' && decision.sessionDisabled === true),
    loading: decision.pending === choice,
    ...(choice === wider && decision.widerHint ? { accessibilityHint: decision.widerHint } : {}),
    ...(decision.onPressIn ? { onPressIn: decision.onPressIn } : {}),
    onPress: () => {
      if (
        locked ||
        sent.current ||
        (choice !== 'deny' && decision.allowDisabled) ||
        (choice === 'session' && decision.sessionDisabled)
      )
        return;
      sent.current = true;
      clearTimeout(unsent.current);
      unsent.current = setTimeout(() => {
        if (!wasPending.current) sent.current = false;
      }, UNSENT_ANSWER_MS);
      decision.onDecide(choice);
    },
  });
  return (
    <>
      <ActionRow actions={[action('deny'), action('once')]} />
      <ActionRow actions={[action(wider)]} />
    </>
  );
}

function ActionRow({ actions }: { actions: readonly ApprovalAction[] }) {
  if (actions.length === 0) return null;
  return (
    <View style={styles.actions}>
      {actions.map((action) => (
        <Button
          key={action.label}
          label={action.label}
          variant={action.variant ?? 'secondary'}
          size="small"
          {...(action.icon ? { icon: action.icon } : {})}
          disabled={action.disabled ?? false}
          loading={action.loading ?? false}
          {...(action.accessibilityLabel ? { accessibilityLabel: action.accessibilityLabel } : {})}
          {...(action.accessibilityHint ? { accessibilityHint: action.accessibilityHint } : {})}
          onPress={action.onPress}
          onPressIn={action.onPressIn}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing.md },
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  noteText: { flexShrink: 1 },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: theme.spacing.sm,
  },
}));

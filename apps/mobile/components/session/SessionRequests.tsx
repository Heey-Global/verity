import {
  parseProjectInquiryAnswerTurn,
  type ProjectInquiry,
  type Row,
  type VerityClient,
} from '@verity/mobile';
import { router } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useLayoutEffect,
  useState,
  type ComponentProps,
  type ComponentRef,
  type ReactNode,
} from 'react';
import {
  ScrollView,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useProjectInquiries } from '../../hooks/useProjectInquiries';
import {
  useReopenableSecretApprovals,
  type ReopenableSecretApprovals,
} from '../../hooks/useReopenableSecretApprovals';
import { DismissedInquiryCards, SessionInquiryRow } from '../project/ProjectInquiryCards';
import { SecretApprovalCard } from '../SecretApprovalCard';
import { ApprovalHeight, RegisterPinnedApproval } from '../ui/ApprovalCard';
import { Button, Card, CardHead, pinnedCardLayout, StatusTag, Text } from '../ui';

/**
 * Requests in a session live in its transcript. A request still waiting for
 * the user is pinned above the composer until its X hides it; hiding decides
 * nothing, it moves the request to the end of the chat with the same buttons.
 * Settled requests stay where they happened: a secret card offers "Review
 * again" when the server can reopen it, and a project answer reads as a card.
 */
export interface SessionRequests {
  client: VerityClient;
  sessionId: string;
  inquiries: ReturnType<typeof useProjectInquiries>;
  secrets: ReopenableSecretApprovals;
  /** Waiting requests the user hid from above the composer, by id. */
  dismissed: ReadonlySet<string>;
  dismiss: (ids: readonly string[]) => void;
  /** The last decision's outcome message until its X or the next request hides it. */
  notice: string | undefined;
  dismissNotice: () => void;
}

export function useSessionRequests(
  client: VerityClient,
  sessionId: string,
  /** Secret history belongs to project sessions only. */
  inProject: boolean,
  pendingPermissionId: string | undefined,
  decisionMessage: string | undefined,
): SessionRequests {
  const inquiries = useProjectInquiries(client, sessionId);
  const secrets = useReopenableSecretApprovals(client, sessionId, inProject, pendingPermissionId);
  const [hidden, setHidden] = useState<{ sessionId: string; ids: ReadonlySet<string> }>();
  const dismissed = useMemo(
    () => (hidden?.sessionId === sessionId ? hidden.ids : new Set<string>()),
    [hidden, sessionId],
  );
  const dismiss = useCallback(
    (ids: readonly string[]) => setHidden({ sessionId, ids: new Set([...dismissed, ...ids]) }),
    [dismissed, sessionId],
  );
  const [notice, dismissNotice] = useDecisionNotice(decisionMessage, pendingPermissionId);
  return { client, sessionId, inquiries, secrets, dismissed, dismiss, notice, dismissNotice };
}

/**
 * Shows a decision's outcome until the user dismisses it or a different
 * request starts waiting; a message for a prompt still waiting stays up. Each
 * decision clears the model's message first, so a repeated failure with the
 * same words is a new message here and shows again after an earlier X.
 */
export function useDecisionNotice(
  message: string | undefined,
  pendingId: string | undefined,
): [string | undefined, () => void] {
  const [seen, setSeen] = useState<{ message: string; pendingId?: string; hidden: boolean }>();
  if (message === undefined ? seen !== undefined : seen?.message !== message)
    setSeen(
      message === undefined
        ? undefined
        : { message, ...(pendingId === undefined ? {} : { pendingId }), hidden: false },
    );
  // A different request waiting supersedes the message for good, even after
  // that request is settled elsewhere and nothing waits any more.
  if (seen && !seen.hidden && pendingId !== undefined && pendingId !== seen.pendingId)
    setSeen({ ...seen, hidden: true });
  const visible = message !== undefined && seen?.message === message && !seen.hidden;
  const dismiss = useCallback(
    () => setSeen((current) => current && { ...current, hidden: true }),
    [],
  );
  return [visible ? message : undefined, dismiss];
}

/** What transcript rows read. Kept apart from the composer-side state, and
 *  memoised on its parts, so streaming does not re-render every row. */
interface RowRequests {
  sessionId: string;
  inquiries: readonly ProjectInquiry[] | undefined;
  secrets: ReopenableSecretApprovals;
}
const RowRequestsContext = createContext<RowRequests | undefined>(undefined);
const TailContext = createContext<{ requests: SessionRequests; tail: ReactNode } | undefined>(
  undefined,
);

/** Makes the requests readable to the transcript's rows and its end. */
export function SessionRequestsProvider({
  requests,
  tail,
  children,
}: {
  requests: SessionRequests;
  /** A hidden waiting permission prompt, drawn at the end of the chat. */
  tail: ReactNode;
  children: ReactNode;
}) {
  const { sessionId, secrets } = requests;
  const inquiries = requests.inquiries.data;
  const rows = useMemo(() => ({ sessionId, inquiries, secrets }), [sessionId, inquiries, secrets]);
  return (
    <RowRequestsContext.Provider value={rows}>
      <TailContext.Provider value={{ requests, tail }}>{children}</TailContext.Provider>
    </RowRequestsContext.Provider>
  );
}

// Keep each prompt mounted when siblings arrive. Bound the group against the
// session column, but measure each card independently of the scroll content.
export function PinnedApprovalStack({ children }: { children: ReactNode }) {
  const { height } = useWindowDimensions();
  // A single card must shrink with the viewport so its own body scrolls
  // before the buttons leave the screen. Keep the same host when siblings arrive.
  // NetworkApprovalPrompt can be mounted without rendering a card.
  const [count, setCount] = useState(0);
  const register = useCallback(() => {
    setCount((n) => n + 1);
    return () => setCount((n) => n - 1);
  }, []);
  const single = count === 1;
  const stack = useRef<ComponentRef<typeof ScrollView>>(null);
  // A remaining card must not inherit the previous stack's scroll offset.
  useLayoutEffect(() => {
    if (single) stack.current?.scrollTo({ y: 0, animated: false });
  }, [single]);
  return (
    <ScrollView
      ref={stack}
      bounces={!single}
      testID="pinned-approval-stack"
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
      style={[pinnedCardLayout, styles.viewport]}
      contentContainerStyle={single ? [styles.pinnedStack, styles.single] : styles.pinnedStack}
    >
      <ApprovalHeight.Provider value={height * 0.6}>
        <RegisterPinnedApproval.Provider value={register}>
          {children}
        </RegisterPinnedApproval.Provider>
      </ApprovalHeight.Provider>
    </ScrollView>
  );
}

/** The waiting project requests above the composer, with the X that hides them. */
export function PinnedProjectRequests({ requests }: { requests: SessionRequests }) {
  return (
    <SessionInquiryRow
      client={requests.client}
      resource={requests.inquiries}
      sessionId={requests.sessionId}
      dismissed={requests.dismissed}
      onDismiss={requests.dismiss}
    />
  );
}

/** The newest end of the transcript: requests hidden from above the composer. */
export function TranscriptRequestTail({ style }: { style: StyleProp<ViewStyle> }) {
  const context = useContext(TailContext);
  if (context === undefined) return null;
  const { requests, tail } = context;
  const inquiries = (
    <DismissedInquiryCards
      client={requests.client}
      resource={requests.inquiries}
      sessionId={requests.sessionId}
      dismissed={requests.dismissed}
    />
  );
  return (
    <View style={[styles.stack, style]}>
      {tail}
      {inquiries}
    </View>
  );
}

function isApproval(row: Row): boolean {
  return (
    row.kind === 'message' &&
    row.message.kind === 'agent-event' &&
    row.message.event.t === 'notice' &&
    row.message.event.secretApproval !== undefined
  );
}

// FlashList positions cells independently, so a gap on its content container
// cannot separate consecutive approvals. Measure the space with the cell.
export function TranscriptApprovalSeparator({
  leadingItem,
  trailingItem,
}: {
  leadingItem: Row;
  trailingItem: Row;
}) {
  return isApproval(leadingItem) && isApproval(trailingItem) ? (
    <View testID="transcript-approval-gap" style={styles.separator} />
  ) : null;
}

type SecretRequest = ComponentProps<typeof SecretApprovalCard>['request'] & {
  id: string;
  decision: NonNullable<ComponentProps<typeof SecretApprovalCard>['decision']>;
};

/** A decided secret request in the transcript, reopenable where the server allows it. */
export function TranscriptSecretApproval({ request }: { request: SecretRequest }) {
  const secrets = useContext(RowRequestsContext)?.secrets;
  const status = secrets?.statuses.get(request.id);
  return (
    <SecretApprovalCard
      key={request.id}
      request={request}
      approvalId={request.id}
      decision={request.decision}
      reopen={
        secrets && status
          ? {
              status,
              working: secrets.reopening === request.id,
              disabled: secrets.reopening !== undefined,
              error: secrets.error?.id === request.id ? secrets.error.text : undefined,
              onPress: () => secrets.reopen(request.id),
            }
          : undefined
      }
    />
  );
}

/**
 * The turn that carries a project's answer into the asking session, drawn as
 * a card. Only a request the server lists for this session, under the same
 * title and with the same answer, becomes a card; any other
 * prompt, including one that only quotes the format, stays the bubble given.
 */
export function InquiryAnswerTurn({ text, children }: { text: string; children: ReactNode }) {
  const requests = useContext(RowRequestsContext);
  const turn = parseProjectInquiryAnswerTurn(text);
  const inquiry =
    turn === null
      ? undefined
      : requests?.inquiries?.find(
          (item) =>
            item.id === turn.inquiryId &&
            item.title === turn.title &&
            // What the agent read must be what the card shows.
            (item.answer ?? '') === turn.answer &&
            item.sourceSessionId === requests.sessionId &&
            item.status === 'answered',
        );
  if (inquiry === undefined) return <>{children}</>;
  return <InquiryAnswerCard inquiry={inquiry} />;
}

function InquiryAnswerCard({ inquiry }: { inquiry: ProjectInquiry }) {
  const target = inquiry.targetProjectName ?? inquiry.targetProjectId;
  return (
    <Card stacked>
      <CardHead
        title={`Answer from ${target}`}
        subtitle={
          inquiry.kind === 'question' ? 'To your question · read-only' : 'To your change request'
        }
        leading={{ icon: 'corner-down-left', intent: 'ready' }}
        trailing={<StatusTag intent="ready" label="Answered" />}
      />
      <Text variant="subtitle">{inquiry.title}</Text>
      <Text selectable>{inquiry.answer ?? ''}</Text>
      <Button
        label="Open target session"
        variant="text"
        size="small"
        icon="arrow-up-right"
        onPress={() =>
          router.push({ pathname: '/session/[id]', params: { id: inquiry.targetSessionId } })
        }
      />
    </Card>
  );
}

const styles = StyleSheet.create((theme) => ({
  single: { flexShrink: 1 },
  viewport: { flexGrow: 0 },
  stack: { gap: theme.spacing.md },
  pinnedStack: { gap: theme.spacing.md, paddingHorizontal: theme.spacing.lg },
  separator: { height: theme.spacing.md },
}));

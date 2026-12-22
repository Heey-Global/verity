import { handoffRouteName, handoffRouteNameKey } from '@verity/events';
import {
  permissionOverview,
  sessionHandoffSummary,
  type AssistantApproval,
  type AssistantConversationItem,
  type SessionHandoffSummary,
  type PermissionDecision,
} from '@verity/mobile';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { decideVerityApproval, readVerityApprovalInput } from '../../lib/verityConversation';
import { approvalLeading } from '../approval/approvalLeading';
import { Icon } from '../Icon';
import { PermissionApprovalCard } from '../session/PermissionApprovalCard';
import { ApprovalCard, Button, Card, StatusDot, StatusTag, Text, type ApprovalAction } from '../ui';
import { VerityMark } from '../VerityMark';

type Assignment = Extract<AssistantConversationItem, { kind: 'assignment' }>;

/**
 * A case Verity hands to another project, as one card from the request to the result
 * (docs/assistant.md). While it waits for the user it is the approval itself: where it
 * goes, the task, the briefing folded with its size, and the two answers. Decided, the
 * same card keeps its head, route and task and shows the session's progress below.
 */
export function HandoffCard({
  item,
  approval,
  onOpenSession,
}: {
  item: Assignment;
  approval: AssistantApproval | undefined;
  onOpenSession: (sessionId: string) => void;
}) {
  const request = useApprovalInput(approval);
  const summary = approval === undefined ? null : sessionHandoffSummary(request.input);
  const [expanded, setExpanded] = useState(false);
  const decision = useApprovalDecision(approval);
  const destination = summary?.destination;
  const existingSession = summary?.targetKind === 'session' || item.sessionId !== undefined;
  const destinationUnavailable = existingSession && item.sessionName === undefined;
  let project = item.project;
  if (destinationUnavailable && item.approvalId !== undefined) project = null;
  if (!existingSession && destination?.project != null && destination.project !== item.projectRef)
    project = destination.project;
  const projectReference = existingSession ? item.projectRef : destination?.project;
  const session =
    item.sessionName ??
    (existingSession ? 'Session name unavailable' : (destination?.session ?? null));
  const sessionLabel = handoffRouteNameKey(session ?? '').toLowerCase();
  const showSessionKind =
    existingSession && (sessionLabel === 'new session' || sessionLabel === 'its one open session');
  return (
    <View testID="handoff-card">
      <Card stacked muted={item.declined === true}>
        <Route project={project} session={session} />
        {showSessionKind ? <Text variant="footnote">Existing session</Text> : null}
        {projectReference != null && (existingSession || projectReference !== project) ? (
          <Text variant="footnote" tone="muted" selectable>
            {handoffRouteName(projectReference)}
          </Text>
        ) : null}
        {approval !== undefined && item.sessionNameAmbiguous === true ? (
          <Text variant="footnote" tone="muted">
            Multiple sessions match this destination.
          </Text>
        ) : null}
        <Text variant="row">{summary?.title ?? item.title}</Text>
        {approval === undefined ? (
          <HandoffProgress item={item} onOpenSession={onOpenSession} />
        ) : summary === null ? (
          <>
            <ApprovalLoad status={request} malformed={request.input !== undefined} />
            <Button
              label="Decline"
              size="compact"
              variant="secondary"
              disabled={decision.deciding !== null}
              loading={decision.deciding === 'deny'}
              onPress={() => decision.decide(false)}
            />
          </>
        ) : (
          <>
            <View style={styles.actions}>
              <View style={styles.flex}>
                <Button
                  label={expanded ? 'Hide briefing' : 'Show briefing'}
                  icon={expanded ? 'chevron-up' : 'chevron-down'}
                  variant="text"
                  size="small"
                  onPress={() => setExpanded(!expanded)}
                />
              </View>
              <Button
                label="Decline"
                size="compact"
                variant="secondary"
                disabled={decision.deciding !== null}
                loading={decision.deciding === 'deny'}
                onPress={() => decision.decide(false)}
              />
              <Button
                label="Hand over"
                size="compact"
                disabled={
                  destinationUnavailable ||
                  item.sessionNameAmbiguous === true ||
                  decision.deciding !== null
                }
                loading={decision.deciding === 'allow'}
                onPress={() => decision.decide(true)}
              />
            </View>
            {expanded ? <Briefing summary={summary} /> : null}
          </>
        )}
      </Card>
    </View>
  );
}

function useApprovalInput(approval: AssistantApproval | undefined) {
  const id = approval?.id;
  const inline = approval?.input;
  const [loaded, setLoaded] = useState<{ id: string; input?: unknown }>();
  const [retry, setRetry] = useState<{ id: string; count: number }>();
  const fetchInput = inline === undefined || retry?.id === id;
  useEffect(() => {
    if (id === undefined || !fetchInput) return;
    let active = true;
    void readVerityApprovalInput(id).then(
      (input) => {
        if (active) setLoaded({ id, input });
      },
      () => {
        if (active) setLoaded({ id });
      },
    );
    return () => {
      active = false;
    };
  }, [id, fetchInput, retry]);
  return {
    input: fetchInput ? (loaded?.id === id ? loaded?.input : undefined) : inline,
    loading: fetchInput && (loaded === undefined || loaded.id !== id),
    fetched: loaded !== undefined && loaded.id === id,
    retry: () => {
      setLoaded(undefined);
      if (id !== undefined) setRetry((previous) => ({ id, count: (previous?.count ?? 0) + 1 }));
    },
  };
}

function ApprovalLoad({
  status,
  malformed = false,
}: {
  status: ReturnType<typeof useApprovalInput>;
  malformed?: boolean;
}) {
  return status.loading ? (
    <StatusDot intent="transient" label="Loading request" />
  ) : (
    <View style={styles.actions}>
      <Text variant="footnote" style={styles.flex}>
        Could not display the full request.
      </Text>
      {malformed && status.fetched ? null : (
        <Button label="Retry" variant="text" size="compact" onPress={status.retry} />
      )}
    </View>
  );
}

/**
 * Any other approval Verity waits for (a mail to send, an event to change), decided here
 * when its summary carries the whole request, as on Home.
 */
export function VerityApprovalCard({
  approval,
  sessionId,
}: {
  approval: AssistantApproval;
  sessionId: string | null;
}) {
  const decision = useApprovalDecision(approval);
  const request = useApprovalInput(approval);
  const overview =
    request.input === undefined ? null : permissionOverview(approval.tool, request.input);
  // Offered only with something to read: never an Allow next to an empty card.
  const decidable = overview?.decidable === true && (overview.lines?.length ?? 0) > 0;
  if (!decidable && request.input !== undefined && sessionId !== null) {
    return (
      <View testID="verity-approval">
        <PermissionApprovalCard
          sessionId={sessionId}
          pending={{
            toolUseId: approval.id,
            tool: approval.tool,
            input: request.input,
            riskClass: 'ask',
            createdAt: 0,
          }}
          deciding={decision.deciding !== null}
          dead={false}
          onDecide={(_id, answer) => decision.decide(answer)}
        />
      </View>
    );
  }
  return (
    <PanelRequest
      testID="verity-approval"
      title="Request"
      approval={approval}
      allowLabel="Allow"
      denyLabel="Deny"
      decidable={decidable}
      canAnswer={sessionId !== null}
    >
      {request.input === undefined ? <ApprovalLoad status={request} /> : null}
      {overview !== null && <Text variant="row">{overview.title}</Text>}
      {decidable
        ? overview?.lines?.map((line, index) => (
            <Text
              key={index}
              variant={line.kind === 'code' ? 'code' : 'bodySmall'}
              tone={line.kind === 'code' ? undefined : 'muted'}
              selectable
            >
              {line.text}
            </Text>
          ))
        : overview?.message !== undefined && (
            <Text variant="bodySmall" tone="muted" numberOfLines={3}>
              {overview.message}
            </Text>
          )}
    </PanelRequest>
  );
}

/** Only a fully readable request may be answered directly in the panel. */
function PanelRequest({
  testID,
  title,
  children,
  approval,
  allowLabel,
  denyLabel,
  decidable,
  canAnswer,
}: {
  testID: string;
  title: string;
  children: ReactNode;
  approval: AssistantApproval;
  allowLabel: string;
  denyLabel: string;
  decidable: boolean;
  canAnswer: boolean;
}) {
  const { deciding, decide } = useApprovalDecision(approval);
  const actions: ApprovalAction[] = canAnswer
    ? [
        {
          label: denyLabel,
          icon: 'x',
          loading: deciding === 'deny',
          disabled: deciding !== null,
          onPress: () => decide(false),
        },
        ...(decidable
          ? [
              {
                label: allowLabel,
                icon: 'check' as const,
                variant: 'primary' as const,
                loading: deciding === 'allow',
                disabled: deciding !== null,
                onPress: () => decide(true),
              },
            ]
          : []),
      ]
    : [];
  return (
    <ApprovalCard
      testID={testID}
      title={title}
      leading={approvalLeading(approval.tool)}
      status={{ intent: 'needsSetup', label: 'Review' }}
      actions={actions}
    >
      {children}
    </ApprovalCard>
  );
}

function useApprovalDecision(approval: AssistantApproval | undefined) {
  const [deciding, setDeciding] = useState<'allow' | 'deny' | null>(null);
  // State re-renders too late to stop a fast double tap; a second decision would fail as
  // already decided and report an approval that went through as "Not decided".
  const running = useRef(false);
  const decide = (allow: boolean | PermissionDecision) => {
    if (running.current || approval === undefined) return;
    running.current = true;
    setDeciding(
      allow === false || (typeof allow !== 'boolean' && allow.behavior === 'deny')
        ? 'deny'
        : 'allow',
    );
    decideVerityApproval(approval, allow)
      .catch((error: unknown) => {
        Alert.alert('Not decided', error instanceof Error ? error.message : 'Try again');
      })
      .finally(() => {
        running.current = false;
        setDeciding(null);
      });
  };
  return { deciding, decide };
}

/** From Verity to the project: the part of a handoff that cannot be undone, drawn first. */
function Route({ project, session }: { project: string | null; session: string | null }) {
  const { theme } = useUnistyles();
  const projectName = project === null ? null : handoffRouteName(project);
  const sessionName = session === null ? null : handoffRouteName(session);
  const name = projectName || 'Project';
  return (
    <View
      style={styles.route}
      testID="handoff-route"
      accessibilityLabel={`From Verity to ${name}${sessionName ? `, ${sessionName}` : ''}`}
    >
      <View style={styles.node}>
        <VerityMark size={28} glow={false} />
        <Text variant="bodySmall">Verity</Text>
      </View>
      <View style={styles.arrow}>
        <View style={styles.arrowLine} />
        <Icon name="arrow-right" size={16} color={theme.colors.action} />
      </View>
      <View style={styles.shrink}>
        <Text variant="row">{name}</Text>
        {sessionName ? <Text variant="footnote">{sessionName}</Text> : null}
      </View>
    </View>
  );
}

function Briefing({ summary }: { summary: SessionHandoffSummary }) {
  return (
    <View style={styles.briefing} testID="handoff-briefing">
      <Text variant="footnote">{briefingSize(summary)}</Text>
      <ScrollView style={styles.briefingScroll} nestedScrollEnabled>
        <Text variant="bodySmall" selectable testID="handoff-briefing-text">
          {summary.briefing}
        </Text>
      </ScrollView>
    </View>
  );
}

function HandoffProgress({
  item,
  onOpenSession,
}: {
  item: Assignment;
  onOpenSession: (sessionId: string) => void;
}) {
  const target = item.sessionId;
  const open =
    target === undefined ? null : (
      <Button
        label="Open session"
        variant="text"
        size="compact"
        onPress={() => onOpenSession(target)}
      />
    );
  if (item.result)
    return (
      <>
        <Text variant="bodySmall" numberOfLines={2} testID="handoff-result">
          {item.result.summary}
        </Text>
        {item.result.blocker ? (
          <Text variant="subtitle" tone="attention" numberOfLines={2}>
            {`Blocker: ${item.result.blocker}`}
          </Text>
        ) : null}
        <View style={styles.actions}>
          <View style={styles.flex}>
            <StatusTag
              intent={item.result.delivered ? 'ready' : 'action'}
              label={item.result.delivered ? 'Done' : 'Open'}
            />
          </View>
          {open}
        </View>
      </>
    );
  if (item.state === 'sent' && target !== undefined)
    return (
      <View style={styles.actions}>
        <View style={styles.flex}>
          <StatusDot
            intent="transient"
            label={item.queued ? 'Awaiting session update' : 'The session is working'}
          />
        </View>
        {open}
      </View>
    );
  if (item.state === 'failed')
    return (
      <Text variant="footnote">
        {item.declined ? "You didn't hand it over · nothing was sent" : 'Could not hand it over'}
      </Text>
    );
  return <StatusDot intent="transient" label="Waiting for session" />;
}

/** "1,277 characters · 7 lines", measured on what the target session receives. */
function briefingSize(summary: SessionHandoffSummary): string {
  const { characters, lines } = summary.briefingSize;
  const group = (value: number) => value.toString().replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
  return `${group(characters)} character${characters === 1 ? '' : 's'} · ${group(lines)} line${
    lines === 1 ? '' : 's'
  }`;
}

const styles = StyleSheet.create((theme) => ({
  flex: { flex: 1 },
  shrink: { flexShrink: 1, minWidth: 0, maxWidth: '62%' },
  route: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.md,
    backgroundColor: theme.colors.surfaceAlt,
    borderRadius: theme.radius.lg,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
  },
  node: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.spacing.sm,
  },
  arrow: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  arrowLine: { flex: 1, height: 1, backgroundColor: theme.colors.border },
  briefing: {
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
    overflow: 'hidden',
  },
  briefingScroll: { maxHeight: 260 },
}));

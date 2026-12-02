import {
  QA_DECISION_LABELS,
  qaActivityView,
  qaIssueLabel,
  qaIssueTitle,
  qaStopReason,
  qaWhen,
  type ProjectQAState,
  type QAActivity,
  type QAActivityView,
  type QAIssue,
  type QAIssueDecision,
  type QARowView,
} from '@verity/mobile';
import { useState } from 'react';
import { Alert, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { IconName } from '../Icon';
import {
  Button,
  Card,
  CardHead,
  Group,
  Row,
  SectionHeader,
  StatusDot,
  StatusTag,
  Text,
} from '../ui';

const HEADLINE: Record<QARowView['state'], string> = {
  needsYou: 'Needs you',
  watching: 'Watching',
  clear: 'All clear',
  access: 'Check access',
  paused: 'Paused',
  off: 'Off',
};

/**
 * The head of the QA page: what QA does now in one line, what it reads and
 * whether it could, and the way to its chat.
 */
export function QAStatusCard({
  state,
  view,
  onChat,
  chatPending = false,
}: {
  state: ProjectQAState;
  /** The project's QA row, so the page says what the row says. */
  view: QARowView | null;
  onChat?: (() => void) | undefined;
  chatPending?: boolean;
}) {
  const source = (readable: boolean, failing: number) =>
    !readable ? (
      <StatusDot intent="unknown" label="Unreadable" />
    ) : failing > 0 ? (
      <StatusDot intent="needsSetup" label={`${String(failing)} failing`} />
    ) : (
      <StatusDot intent="ready" label="Passing" />
    );
  const subtitle =
    view && view.checked && view.state !== 'clear'
      ? `${view.subtitle} · ${view.checked.toLowerCase()}`
      : view?.subtitle;
  return (
    <Card stacked divided>
      <CardHead
        title={view ? HEADLINE[view.state] : 'QA'}
        subtitle={subtitle}
        leading={{
          icon: 'shield',
          ...(view?.state === 'needsYou' || view?.state === 'access'
            ? { intent: 'needsSetup' as const }
            : view?.state === 'clear'
              ? { intent: 'ready' as const }
              : {}),
        }}
        trailing={
          onChat ? (
            <Button
              label="Chat"
              icon="message-square"
              variant="secondary"
              size="compact"
              loading={chatPending}
              onPress={onChat}
              accessibilityHint="Opens the chat with this project's QA"
            />
          ) : undefined
        }
      />
      <View style={styles.columns}>
        <View style={styles.column}>
          <Text variant="label">Pull requests</Text>
          {source(state.sources.pullRequests.readable, state.sources.pullRequests.failing)}
        </View>
        <View style={styles.column}>
          <Text variant="label">CI on main</Text>
          {source(state.sources.ci.readable, state.sources.ci.failing)}
        </View>
      </View>
      {state.brakeAt ? (
        <Text variant="bodySmall" tone="muted">
          Repairs started unusually fast, so QA paused all repairs. An administrator releases the
          brake in Settings › QA.
        </Text>
      ) : null}
    </Card>
  );
}

/** Why QA stopped on an issue, with its reason in plain words. */
function stopLine(issue: QAIssue): string {
  const reason = qaStopReason(issue.reason);
  return issue.detail ? `${reason} ${issue.detail}` : reason;
}

/**
 * The issues where QA stopped and waits for the user, each answered in place.
 * Nothing when QA needs nothing.
 */
export function QANeedsYou({
  issues,
  canDecide,
  onDecide,
  onOpen,
}: {
  issues: readonly QAIssue[];
  canDecide: boolean;
  onDecide: (issue: QAIssue, decision: QAIssueDecision) => Promise<void>;
  onOpen: (issue: QAIssue) => void;
}) {
  const [pending, setPending] = useState<{ id: string; decision: QAIssueDecision }>();
  const stopped = issues.filter((issue) => issue.state === 'needs_you');
  if (!stopped.length) return null;
  const decide = (issue: QAIssue, decision: QAIssueDecision) => {
    setPending({ id: issue.id, decision });
    void onDecide(issue, decision)
      .catch((caught: unknown) =>
        Alert.alert('Not sent', caught instanceof Error ? caught.message : 'Please try again.'),
      )
      .finally(() => setPending(undefined));
  };
  return (
    <View>
      <SectionHeader title={`Needs you · ${String(stopped.length)}`} />
      <Group>
        {stopped.map((issue) => (
          <Row
            key={issue.id}
            title={qaIssueTitle(issue.key, issue.title)}
            subtitle={stopLine(issue)}
            tag={<StatusTag intent="needsSetup" label="Needs you" />}
            leading={{ icon: issueIcon(issue.key), intent: 'needsSetup' }}
            navigates
            onPress={() => onOpen(issue)}
            answers={
              canDecide ? (
                <View style={styles.actions}>
                  {(Object.keys(QA_DECISION_LABELS) as QAIssueDecision[]).map((decision) => (
                    <Button
                      key={decision}
                      label={QA_DECISION_LABELS[decision]}
                      variant="answer"
                      size="small"
                      loading={pending?.id === issue.id && pending.decision === decision}
                      disabled={pending?.id === issue.id}
                      onPress={() => decide(issue, decision)}
                    />
                  ))}
                </View>
              ) : undefined
            }
          />
        ))}
      </Group>
    </View>
  );
}

function issueIcon(key: string): IconName {
  return key.startsWith('pr:') ? 'git-pull-request' : 'activity';
}

const ACTIVITY_ICON: Record<QAActivityView['icon'], IconName> = {
  'pull-request': 'git-pull-request',
  workflow: 'activity',
  fixed: 'check-circle',
  'needs-you': 'alert-circle',
  decided: 'corner-down-right',
};

/** The steps shown before "Show more". */
const ACTIVITY_SHOWN = 8;

/** What QA did, newest first, in plain words; a step opens its issue. */
export function QAActivityList({
  activity,
  onOpenIssue,
  now = Date.now(),
}: {
  activity: readonly QAActivity[];
  onOpenIssue: (issueId: string) => void;
  now?: number;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? activity : activity.slice(0, ACTIVITY_SHOWN);
  return (
    <View>
      <SectionHeader title="What QA did" />
      {activity.length === 0 ? (
        <Text variant="bodySmall" tone="muted" style={styles.empty}>
          Nothing yet. QA lists here what it sees and does when a pull request or CI run fails.
        </Text>
      ) : (
        <Group>
          {shown.map((entry) => {
            const view = qaActivityView(entry, now);
            const issueId = entry.issueId;
            return (
              <Row
                key={entry.id}
                title={view.title}
                subtitle={view.subtitle}
                leading={{
                  icon: ACTIVITY_ICON[view.icon],
                  ...(view.intent === 'unknown' ? { quiet: true } : { intent: view.intent }),
                }}
                {...(issueId ? { navigates: true, onPress: () => onOpenIssue(issueId) } : {})}
              />
            );
          })}
          {!all && activity.length > ACTIVITY_SHOWN ? (
            <Row
              title={`Show ${String(activity.length - ACTIVITY_SHOWN)} more`}
              leading={{ icon: 'chevron-down', quiet: true }}
              onPress={() => setAll(true)}
            />
          ) : null}
        </Group>
      )}
    </View>
  );
}

/** One issue: why QA stopped and the answers, its timeline, and the evidence QA checked. */
export function QAIssueDetail({
  issue,
  projectName,
  canDecide,
  onDecide,
  onOpenSession,
  archived = false,
}: {
  issue: QAIssue;
  projectName: string;
  canDecide: boolean;
  onDecide: (decision: QAIssueDecision) => Promise<void>;
  onOpenSession: (sessionId: string) => void;
  /** The case's repair session is archived: settled for two days, kept for its history. */
  archived?: boolean;
}) {
  const [pending, setPending] = useState<QAIssueDecision>();
  const decide = (decision: QAIssueDecision) => {
    setPending(decision);
    void onDecide(decision)
      .catch((caught: unknown) =>
        Alert.alert('Not sent', caught instanceof Error ? caught.message : 'Please try again.'),
      )
      .finally(() => setPending(undefined));
  };
  const stopped = issue.state === 'needs_you';
  const resolved = issue.state === 'resolved';
  const tries = `${String(issue.roundsUsed)} of ${String(issue.roundsAllowed)} tries`;
  const steps: {
    title: string;
    subtitle: string;
    intent: 'ready' | 'needsSetup' | 'unknown' | 'transient';
  }[] = [
    {
      title: 'Failed',
      subtitle: `${qaWhen(issue.detectedAt)}${issue.failing ? ` · ${issue.failing}` : ''}`,
      intent: 'ready',
    },
    {
      title: 'Who fixes it',
      subtitle: issue.originSessionId
        ? 'The session that opened the pull request'
        : issue.sessionId
          ? 'A repair session QA started'
          : 'Nobody yet',
      intent: issue.sessionId || issue.originSessionId ? 'ready' : 'unknown',
    },
    {
      title: 'Repair',
      subtitle: issue.originSessionId && !issue.roundsUsed ? 'By its session' : tries,
      intent: issue.repairing ? 'transient' : issue.roundsUsed > 0 ? 'ready' : 'unknown',
    },
    {
      title: 'Result',
      subtitle: stopped
        ? 'Still failing · waiting for your decision'
        : resolved
          ? 'Checks pass on the current revision'
          : issue.state === 'deferred'
            ? 'Put off until the pull request changes'
            : issue.state === 'taken_over'
              ? 'Taken over by you'
              : 'Waiting for the next check',
      intent: stopped ? 'needsSetup' : resolved ? 'ready' : 'unknown',
    },
  ];
  const title = qaIssueTitle(issue.key, issue.title);
  return (
    <>
      <Card stacked divided attention={stopped}>
        <CardHead
          title={title}
          subtitle={[projectName, issue.author].filter(Boolean).join(' · ')}
          leading={{
            icon: issueIcon(issue.key),
            ...(stopped ? { intent: 'needsSetup' as const } : {}),
          }}
          trailing={
            stopped ? (
              <StatusTag intent="needsSetup" label="Needs you" />
            ) : resolved ? (
              <StatusTag intent="ready" label="Fixed" />
            ) : undefined
          }
        />
        {stopped ? (
          <View style={styles.stack}>
            <Text variant="body">{stopLine(issue)}</Text>
            {canDecide ? (
              <View style={styles.actions}>
                {(Object.keys(QA_DECISION_LABELS) as QAIssueDecision[]).map((decision, index) => (
                  <Button
                    key={decision}
                    label={QA_DECISION_LABELS[decision]}
                    size="compact"
                    variant={index === 0 ? 'primary' : 'secondary'}
                    loading={pending === decision}
                    disabled={pending !== undefined}
                    onPress={() => decide(decision)}
                  />
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
      </Card>
      <SectionHeader title="Timeline" />
      <Group>
        {steps.map((step) => (
          <Row
            key={step.title}
            title={step.title}
            subtitle={step.subtitle}
            leading={{ dot: step.intent }}
          />
        ))}
      </Group>
      <SectionHeader title="Evidence" />
      <Group>
        <Row
          title="Failing"
          trailing={<Text variant="bodySmall">{issue.failing ?? 'Unknown'}</Text>}
        />
        <Row
          title="Revision"
          trailing={<Text variant="bodySmall">{issue.revision?.slice(0, 7) ?? 'Unknown'}</Text>}
        />
        {issue.sessionId ? (
          <Row
            title="Session"
            subtitle={[issue.sessionName ?? 'Repair session', archived ? 'archived' : null]
              .filter(Boolean)
              .join(' · ')}
            leading={{ icon: 'message-square' }}
            navigates
            onPress={() => onOpenSession(issue.sessionId!)}
          />
        ) : null}
        <Row title="Tries" trailing={<Text variant="bodySmall">{tries}</Text>} />
        {issue.incidents > 1 ? (
          <Row
            title="Failed revisions"
            trailing={<Text variant="bodySmall">{String(issue.incidents)}</Text>}
          />
        ) : null}
      </Group>
    </>
  );
}

/** "PR #88": the issue's label for a screen title. */
export function qaIssueScreenTitle(issue: QAIssue | undefined): string {
  return issue ? qaIssueLabel(issue.key) : 'QA';
}

const styles = StyleSheet.create((theme) => ({
  columns: { flexDirection: 'row', gap: theme.spacing.lg },
  column: { flex: 1, gap: theme.spacing.xs },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  stack: { gap: theme.spacing.sm },
  empty: { marginTop: theme.spacing.md },
}));

import {
  QA_CASE_PHASES,
  QA_DECISION_LABELS,
  QA_HISTORY_DAYS,
  qaActivityView,
  qaCasePhase,
  qaFixedOnTheirOwn,
  qaHistory,
  qaInProgress,
  qaIssueLabel,
  qaIssueTitle,
  qaNextStep,
  qaStopReason,
  qaWhen,
  type ProjectQAState,
  type QAActivity,
  type QAInProgressView,
  type QAIssue,
  type QAIssueDecision,
  type QARowView,
} from '@verity/mobile';
import { useState } from 'react';
import { Alert, Linking, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { IconName } from '../Icon';
import {
  Button,
  Card,
  CardHead,
  Group,
  PhaseBar,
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

const CASE_ICON: Record<QAInProgressView['icon'], IconName> = {
  'pull-request': 'git-pull-request',
  workflow: 'activity',
};

/** The cases QA or a session is working on, one row each however often their checks flipped. */
export function QAInProgress({
  issues,
  onOpenIssue,
}: {
  issues: readonly QAIssue[];
  onOpenIssue: (issueId: string) => void;
}) {
  const cases = qaInProgress(issues);
  if (!cases.length) return null;
  return (
    <View>
      <SectionHeader title={`In progress · ${String(cases.length)}`} />
      <Group>
        {cases.map((view) => (
          <Row
            key={view.id}
            title={view.title}
            subtitle={view.subtitle}
            leading={{ icon: CASE_ICON[view.icon] }}
            answers={<PhaseBar phases={QA_CASE_PHASES} current={view.phase} />}
            navigates
            onPress={() => onOpenIssue(view.id)}
          />
        ))}
      </Group>
    </View>
  );
}

/** The settled cases shown before "Show more". */
const HISTORY_SHOWN = 5;

/** How the cases of the last 30 days ended, newest first; a case opens its page. */
export function QAHistory({
  issues,
  onOpenIssue,
  now = Date.now(),
}: {
  issues: readonly QAIssue[];
  onOpenIssue: (issueId: string) => void;
  now?: number;
}) {
  const [all, setAll] = useState(false);
  const [quietOpen, setQuietOpen] = useState(false);
  const { cases, quiet, summary } = qaHistory(issues, now);
  const shown = all ? cases : cases.slice(0, HISTORY_SHOWN);
  const row = (view: (typeof cases)[number]) => (
    <Row
      key={view.id}
      title={view.title}
      subtitle={view.subtitle}
      leading={{ dot: view.intent }}
      navigates
      onPress={() => onOpenIssue(view.id)}
    />
  );
  return (
    <View>
      <SectionHeader title={`History · last ${String(QA_HISTORY_DAYS)} days`} />
      {cases.length + quiet.length === 0 ? (
        <Text variant="bodySmall" tone="muted" style={styles.empty}>
          No cases yet. When a pull request or CI run fails, QA lists here how each case ended.
        </Text>
      ) : (
        <>
          <Text variant="bodySmall" tone="muted" style={styles.summary}>
            {summary}
          </Text>
          <Group>
            {shown.map(row)}
            {!all && cases.length > HISTORY_SHOWN ? (
              <Row
                title={`Show ${String(cases.length - HISTORY_SHOWN)} more`}
                leading={{ icon: 'chevron-down', quiet: true }}
                onPress={() => setAll(true)}
              />
            ) : null}
            {quiet.length ? (
              <Row
                title={qaFixedOnTheirOwn(quiet.length)}
                subtitle="Green again without a repair by QA or a session"
                leading={{ icon: quietOpen ? 'chevron-up' : 'chevron-down', quiet: true }}
                onPress={() => setQuietOpen((open) => !open)}
                expanded={quietOpen}
              />
            ) : null}
            {quietOpen ? quiet.map(row) : null}
          </Group>
        </>
      )}
    </View>
  );
}

/** "Open on GitHub" for github.com, otherwise the plain browser. */
function forgeLinkLabel(url: string): string {
  // React Native's URL has no hostname without a polyfill; the scheme is checked already.
  return /^https:\/\/github\.com\//i.test(url) ? 'Open on GitHub' : 'Open in browser';
}

/**
 * One case: where it stands on the same phase bar as the list and what comes
 * next, the checks that failed, the ways to it, and what happened so far.
 */
export function QAIssueDetail({
  issue,
  canDecide,
  onDecide,
  onOpenSession,
  onRepairNow,
  archived = false,
  activity = [],
  now = Date.now(),
}: {
  issue: QAIssue;
  canDecide: boolean;
  onDecide: (decision: QAIssueDecision) => Promise<void>;
  onOpenSession: (sessionId: string) => void;
  /** One try of the case's revision now; offered where the server says it helps. */
  onRepairNow?: (() => Promise<void>) | undefined;
  /** The case's repair session is archived: settled for two days, kept for its history. */
  archived?: boolean;
  /** QA's recent steps; those of this case make up "What happened". */
  activity?: readonly QAActivity[];
  now?: number;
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
  const [repairing, setRepairing] = useState(false);
  const repairNow = () => {
    if (!onRepairNow) return;
    setRepairing(true);
    void onRepairNow()
      .catch((caught: unknown) =>
        Alert.alert('Not started', caught instanceof Error ? caught.message : 'Please try again.'),
      )
      .finally(() => setRepairing(false));
  };
  const offerRepair = canDecide && issue.repairNow && !!onRepairNow;
  const stopped = issue.state === 'needs_you';
  const resolved = issue.state === 'resolved';
  const failing = issue.state === 'open' || stopped;
  const phase = qaCasePhase(issue);
  const next = qaNextStep(issue);
  const sessionId = issue.sessionId ?? issue.originSessionId;
  // Older servers name no checks; their summary line stands in for the list.
  const checks = issue.checks.length ? issue.checks : issue.failing ? [issue.failing] : [];
  // What happened, oldest first, as far as QA's recent steps reach.
  const happened = activity
    .filter((entry) => entry.issueId === issue.id)
    .reverse()
    .map((entry) => ({ id: entry.id, ...qaActivityView(entry, now) }));
  return (
    <>
      <Card stacked divided attention={stopped}>
        <CardHead
          title={qaIssueTitle(issue.key, issue.title)}
          subtitle={[issue.title ? qaIssueLabel(issue.key) : null, issue.author]
            .filter(Boolean)
            .join(' · ')}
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
        {phase >= 0 ? <PhaseBar phases={QA_CASE_PHASES} current={phase} /> : null}
        {next ? <Text variant="body">{`Next: ${next}`}</Text> : null}
        {stopped ? (
          <View style={styles.stack}>
            <Text variant="bodySmall" tone="muted">
              {stopLine(issue)}
            </Text>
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
      {failing && checks.length ? (
        <>
          <SectionHeader title="Failed checks" />
          <Group>
            {checks.map((name) => (
              <Row key={name} title={name} leading={{ dot: 'needsSetup' }} />
            ))}
          </Group>
        </>
      ) : null}
      {offerRepair || issue.url || sessionId ? (
        <View style={[styles.actions, styles.links]}>
          {offerRepair ? (
            <Button
              label="Repair now"
              icon="tool"
              size="compact"
              loading={repairing}
              disabled={repairing || pending !== undefined}
              onPress={repairNow}
              accessibilityHint="Starts one repair of this revision; QA's mode stays as it is"
            />
          ) : null}
          {issue.url ? (
            <Button
              label={forgeLinkLabel(issue.url)}
              icon="external-link"
              size="compact"
              variant="secondary"
              onPress={() => void Linking.openURL(issue.url!).catch(() => undefined)}
            />
          ) : null}
          {sessionId ? (
            <Button
              label={archived ? 'Open archived session' : 'Open session'}
              icon="message-square"
              size="compact"
              variant="secondary"
              onPress={() => onOpenSession(sessionId)}
            />
          ) : null}
        </View>
      ) : null}
      <SectionHeader title="What happened" />
      <Group>
        {happened.length ? (
          happened.map((step) => (
            <Row
              key={step.id}
              title={step.title}
              subtitle={step.subtitle}
              leading={{ dot: step.intent }}
            />
          ))
        ) : (
          <Row title="Failed" subtitle={qaWhen(issue.detectedAt)} leading={{ dot: 'needsSetup' }} />
        )}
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
  summary: { marginBottom: theme.spacing.sm },
  links: { marginTop: theme.spacing.md },
}));

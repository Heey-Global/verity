import {
  projectTitle,
  qaMetricLabel,
  qaRowView,
  type QAMetricKey,
  type QAMode,
  type QATimeLost,
  type VerityClient,
} from '@verity/mobile';
import { useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, RefreshControl, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { dispatchTasks } from '../../lib/taskDispatch';
import { useProjectDetail } from '../../lib/useProjectDetail';
import { useProjectQA } from '../../lib/useProjectQA';
import { useQAMetrics } from '../../lib/useQAMetrics';
import { FileSheetHeader, HeaderIconButton } from '../files/FileSheetHeader';
import { Button, Text } from '../ui';
import {
  QAHistory,
  QAInProgress,
  QAIssueDetail,
  QANeedsYou,
  QAStatusCard,
  qaIssueScreenTitle,
} from './ProjectQAPage';
import { QAMetricDetail, QAThisWeek, QATimeLostSection } from './ProjectQAMetrics';

/**
 * Whether QA's daily collection runs in a mode (docs/ci-supervision.md:
 * "whose QA watches (not off or paused)"). A new mode must take a side here.
 */
const QA_COLLECTS: Record<QAMode, boolean> = {
  off: false,
  paused: false,
  monitor: true,
  automatic: true,
};

/**
 * A project's QA as one page (docs/ci-supervision.md): what QA does now with
 * the way to its chat, what waits for the user, and what QA did. Shared by the
 * QA screen on a phone and the right column of a wide screen.
 */
export function ProjectQAView({
  client,
  projectId,
  onOpenIssue,
  onOpenMetric,
  onOpenSession,
  header,
}: {
  client: VerityClient;
  projectId: string;
  onOpenIssue: (issueId: string) => void;
  onOpenMetric: (metric: QAMetricKey) => void;
  onOpenSession: (sessionId: string) => void;
  /** Drawn above the page where no navigation bar names it (the wide column). */
  header?: (name: string) => ReactNode;
}) {
  const { detail } = useProjectDetail(client, projectId);
  const qa = useProjectQA(client, projectId, true);
  const metrics = useQAMetrics(client, projectId);
  const [chatPending, setChatPending] = useState(false);
  const name = detail ? projectTitle(detail.project) : 'Project';
  const summary = detail?.project.qaSummary;
  const state = qa.state;
  // The server checks every answer; the app only hides what the viewer surely may not do.
  const canCode = detail?.viewer?.canCode ?? true;
  const canChat = detail?.viewer?.canExecute ?? canCode;
  const watching =
    state !== undefined &&
    state.enabled &&
    state.coding &&
    state.mode !== null &&
    QA_COLLECTS[state.mode];
  const openChat = () => {
    if (state?.sessionId) {
      onOpenSession(state.sessionId);
      return;
    }
    setChatPending(true);
    client.projectQA
      .chat(projectId)
      .then(onOpenSession, (caught: unknown) =>
        Alert.alert(
          'Chat not available',
          caught instanceof Error ? caught.message : 'Please try again.',
        ),
      )
      .finally(() => setChatPending(false));
  };
  return (
    <View style={styles.root} testID="project-qa">
      {header?.(name)}
      {state === undefined ? (
        <Pending error={qa.error} onRetry={qa.reload} />
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={
            <RefreshControl
              refreshing={false}
              onRefresh={() => void Promise.all([qa.reload(), metrics.reload()])}
            />
          }
        >
          <QAStatusCard
            state={state}
            view={summary ? qaRowView(summary) : null}
            onChat={
              state.sessionId || (canChat && state.enabled && state.coding && state.mode !== 'off')
                ? openChat
                : undefined
            }
            chatPending={chatPending}
          />
          <QANeedsYou
            issues={state.issues}
            canDecide={canCode}
            onDecide={async (issue, decision) => {
              qa.setState(await client.projectQA.decide(projectId, issue.id, decision));
            }}
            onOpen={(issue) => onOpenIssue(issue.id)}
          />
          <QAInProgress issues={state.issues} onOpenIssue={onOpenIssue} />
          <QAThisWeek
            data={metrics.data}
            error={metrics.error}
            onRetry={() => void metrics.reload()}
            watching={watching}
            onOpenMetric={onOpenMetric}
          />
          <QATimeLostSection
            data={metrics.data}
            canStart={canChat}
            onStartFix={async (found) => {
              const sessionId = await startFix(client, projectId, found);
              // The start succeeded; the reload reports its own errors.
              void metrics.reload();
              return sessionId;
            }}
            onOpenSession={onOpenSession}
          />
          <QAHistory issues={state.issues} onOpenIssue={onOpenIssue} />
        </ScrollView>
      )}
    </View>
  );
}

/**
 * "Start fix" on a "Where time is lost" suggestion: its task, under the id the
 * server fixed per rule and week, goes to a new session in the project, which
 * starts working on it at once. Saving twice keeps one task, and a task that
 * already went to a session opens that session instead of starting another.
 */
async function startFix(
  client: VerityClient,
  projectId: string,
  found: QATimeLost,
): Promise<string> {
  let task = await client.saveTask(found.taskId, {
    projectId,
    title: found.task.title,
    detail: found.task.detail,
  });
  if (task.sessionId && task.status !== 'done' && task.status !== 'dropped') return task.sessionId;
  // The rule still fires after the task was closed: the fix did not hold, so it reopens.
  if (task.status === 'done' || task.status === 'dropped')
    task = await client.updateTask(task.id, { expectedRevision: task.revision, status: 'open' });
  return dispatchTasks([task]);
}

/** One QA issue, by id; it may have left QA's list since it was opened. */
export function ProjectQAIssueView({
  client,
  projectId,
  issueId,
  onOpenSession,
  header,
}: {
  client: VerityClient;
  projectId: string;
  issueId: string;
  onOpenSession: (sessionId: string) => void;
  header?: (title: string) => ReactNode;
}) {
  const { detail } = useProjectDetail(client, projectId);
  const qa = useProjectQA(client, projectId, true);
  const issue = qa.state?.issues.find((row) => row.id === issueId);
  const canCode = detail?.viewer?.canCode ?? true;
  return (
    <View style={styles.root} testID="project-qa-issue">
      {header?.(qaIssueScreenTitle(issue))}
      {qa.state === undefined ? (
        <Pending error={qa.error} onRetry={qa.reload} />
      ) : !issue ? (
        <View style={styles.centered}>
          <Text variant="body" tone="muted">
            This issue is no longer tracked.
          </Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          <QAIssueDetail
            issue={issue}
            canDecide={canCode}
            onDecide={async (decision) => {
              qa.setState(await client.projectQA.decide(projectId, issue.id, decision));
            }}
            onOpenSession={onOpenSession}
            onRepairNow={async () => {
              qa.setState(await client.projectQA.repairNow(projectId, issue.id));
            }}
            archived={
              qa.state.repairSessions.find((row) => row.session_id === issue.sessionId)
                ?.archived === true
            }
            activity={qa.state.activity}
          />
        </ScrollView>
      )}
    </View>
  );
}

/** One weekly number on its own page. */
export function ProjectQAMetricView({
  client,
  projectId,
  metric,
  header,
}: {
  client: VerityClient;
  projectId: string;
  metric: QAMetricKey;
  header?: (title: string) => ReactNode;
}) {
  const metrics = useQAMetrics(client, projectId);
  return (
    <View style={styles.root} testID="project-qa-metric">
      {header?.(qaMetricLabel(metric))}
      {metrics.data === undefined ? (
        <Pending error={metrics.error} onRetry={metrics.reload} />
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={<RefreshControl refreshing={false} onRefresh={metrics.reload} />}
        >
          <QAMetricDetail data={metrics.data} metric={metric} />
        </ScrollView>
      )}
    </View>
  );
}

/**
 * QA in the wide layout's right column: the page, and an issue over it with a
 * way back. Closing returns the column to the session underneath.
 */
export function ProjectQAPane({
  client,
  projectId,
  onClose,
  onOpenSession,
}: {
  client: VerityClient;
  projectId: string;
  onClose: () => void;
  onOpenSession: (sessionId: string) => void;
}) {
  const [issueId, setIssueId] = useState<string | null>(null);
  const [metric, setMetric] = useState<QAMetricKey | null>(null);
  const close = <HeaderIconButton icon="x" accessibilityLabel="Close QA" onPress={onClose} />;
  if (metric)
    return (
      <ProjectQAMetricView
        client={client}
        projectId={projectId}
        metric={metric}
        header={(title) => (
          <View style={styles.paneHeader}>
            <FileSheetHeader
              leading={
                <HeaderIconButton
                  icon="chevron-left"
                  accessibilityLabel="Back to QA"
                  onPress={() => setMetric(null)}
                />
              }
              title={title}
              trailing={close}
            />
          </View>
        )}
      />
    );
  if (issueId)
    return (
      <ProjectQAIssueView
        client={client}
        projectId={projectId}
        issueId={issueId}
        onOpenSession={onOpenSession}
        header={(title) => (
          <View style={styles.paneHeader}>
            <FileSheetHeader
              leading={
                <HeaderIconButton
                  icon="chevron-left"
                  accessibilityLabel="Back to QA"
                  onPress={() => setIssueId(null)}
                />
              }
              title={title}
              trailing={close}
            />
          </View>
        )}
      />
    );
  return (
    <ProjectQAView
      client={client}
      projectId={projectId}
      onOpenIssue={setIssueId}
      onOpenMetric={setMetric}
      onOpenSession={onOpenSession}
      header={(name) => (
        <View style={styles.paneHeader}>
          <FileSheetHeader title={`QA · ${name}`} trailing={close} />
        </View>
      )}
    />
  );
}

function Pending({ error, onRetry }: { error: string | undefined; onRetry: () => void }) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.centered}>
      {error ? (
        <>
          <Text variant="body" tone="muted">
            {error}
          </Text>
          <Button label="Retry" variant="secondary" size="compact" onPress={onRetry} />
        </>
      ) : (
        <ActivityIndicator color={theme.colors.text} />
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.lg, gap: theme.spacing.sm },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: theme.spacing.md },
  paneHeader: { paddingHorizontal: theme.spacing.lg, paddingTop: theme.spacing.md },
}));

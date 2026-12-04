import {
  QA_METRIC_KEYS,
  qaMetricDetail,
  qaMetricSeconds,
  qaMetricTiles,
  type ProjectQAMetrics,
  type QATimeLost,
  type QAMetricKey,
} from '@verity/mobile';
import { useState } from 'react';
import { Alert, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
  Button,
  Card,
  CardHead,
  Group,
  MetricTile,
  MetricTiles,
  Row,
  SectionHeader,
  ShareBar,
  StatusDot,
  Text,
  WeekLine,
} from '../ui';

export const isQAMetricKey = (value: unknown): value is QAMetricKey =>
  (QA_METRIC_KEYS as readonly unknown[]).includes(value);

/**
 * The QA page's "This week" (docs/ci-supervision.md § Weekly development
 * metrics): four numbers against last week, each opening its own page. Before
 * QA's first collection it says when the numbers come, and only while QA
 * watches; a project QA never collected shows nothing. While QA does not
 * watch, the numbers stay with the day they were last collected.
 */
export function QAThisWeek({
  data,
  error,
  onRetry,
  watching,
  onOpenMetric,
}: {
  data: ProjectQAMetrics | undefined;
  /** Why the numbers could not be read; shown only while none were. */
  error: string | undefined;
  onRetry: () => void;
  watching: boolean;
  onOpenMetric: (key: QAMetricKey) => void;
}) {
  if (!data)
    return error ? (
      <>
        <SectionHeader title="This week" />
        <Text variant="bodySmall" tone="muted">
          {error}
        </Text>
        <View style={styles.retry}>
          <Button label="Retry" variant="secondary" size="compact" onPress={onRetry} />
        </View>
      </>
    ) : null;
  const metrics = data.metrics;
  if (!metrics)
    return watching ? (
      <>
        <SectionHeader title="This week" />
        <Text variant="bodySmall" tone="muted">
          QA counts CI duration, green on first try and release times after its first daily
          collection.
        </Text>
      </>
    ) : null;
  const tiles = qaMetricTiles(metrics);
  const compared = tiles.some((tile) => tile.better !== undefined);
  return (
    <>
      <SectionHeader title={compared ? 'This week · against last week' : 'This week'} />
      <MetricTiles>
        {tiles.map((tile) => (
          <MetricTile
            key={tile.key}
            label={tile.label}
            value={tile.value}
            basis={tile.basis}
            {...(tile.change ? { change: tile.change } : {})}
            {...(tile.better === undefined ? {} : { better: tile.better })}
            {...(tile.weeks ? { weeks: tile.weeks } : {})}
            onPress={() => onOpenMetric(tile.key)}
            testID={`qa-metric-${tile.key}`}
          />
        ))}
      </MetricTiles>
      {watching || !data.collectedAt ? null : (
        // Paused or off, QA collects nothing, so an empty week is not a quiet one.
        <Text variant="bodySmall" tone="muted">
          QA collects these numbers only while it watches. Last collected{' '}
          {new Date(data.collectedAt).toLocaleDateString('en', { month: 'short', day: 'numeric' })}.
        </Text>
      )}
    </>
  );
}

/**
 * "Where time is lost" (decision 9af64707): up to three places QA's rules found
 * CI time going over the last seven days, largest first. Each names its
 * evidence and when it counts as solved, and "Start fix" hands it to a new
 * session in the project; QA changes nothing itself. It appears only once the
 * server judged the week.
 */
export function QATimeLostSection({
  data,
  canStart,
  onStartFix,
  onOpenSession,
}: {
  data: ProjectQAMetrics | undefined;
  /** The viewer may run sessions in the project; the server checks again. */
  canStart: boolean;
  /** Starts the session working on the suggestion and answers its id. */
  onStartFix: (found: QATimeLost) => Promise<string>;
  onOpenSession: (sessionId: string) => void;
}) {
  if (!data?.metrics) return null;
  const found = data.timeLost;
  // Without a finding from the server (none yet, or an older server) the section stays away.
  if (!found) return null;
  return (
    <>
      <SectionHeader title="Where time is lost · last 7 days" />
      {found.length ? (
        found.map((row) => (
          <TimeLostCard
            key={row.key}
            found={row}
            canStart={canStart}
            onStart={onStartFix}
            onOpenSession={onOpenSession}
          />
        ))
      ) : (
        <Text variant="bodySmall" tone="muted">
          Nothing stands out in the last 7 days.
        </Text>
      )}
    </>
  );
}

function TimeLostCard({
  found,
  canStart,
  onStart,
  onOpenSession,
}: {
  found: QATimeLost;
  canStart: boolean;
  onStart: (found: QATimeLost) => Promise<string>;
  onOpenSession: (sessionId: string) => void;
}) {
  const [pending, setPending] = useState(false);
  // The session just started, until the reloaded numbers name it: the card must
  // not offer the start again while they load, or a second tap looks unanswered.
  // Once a reload answers (a new `found`), the server's word wins, even when it
  // says the fix is gone: the task may have been dropped elsewhere meanwhile.
  const [started, setStarted] = useState<{ sessionId: string; for: QATimeLost } | null>(null);
  const bridging = started?.for === found ? started.sessionId : null;
  const fix = found.fix ?? (bridging ? { sessionId: bridging, done: false } : null);
  const session = fix?.sessionId;
  const start = () => {
    setPending(true);
    onStart(found)
      .then((sessionId) => {
        setStarted({ sessionId, for: found });
        onOpenSession(sessionId);
      })
      .catch((caught: unknown) =>
        Alert.alert(
          'Fix not started',
          caught instanceof Error ? caught.message : 'Please try again.',
        ),
      )
      .finally(() => setPending(false));
  };
  return (
    <Card stacked>
      <CardHead
        title={found.title}
        subtitle={found.evidence}
        leading={{ icon: 'clock' }}
        wrapTitle
      />
      <Text variant="bodySmall" tone="muted">
        {found.goal} Worth about {qaMetricSeconds(found.savedSeconds)} a week.
      </Text>
      {fix ? (
        <View style={styles.fix}>
          <StatusDot
            intent={fix.done ? 'ready' : 'transient'}
            label={fix.done ? 'Fixed · QA checks it over the next 7 days' : 'Fix in progress'}
          />
          {session ? (
            <Button
              label="Open session"
              variant="secondary"
              size="compact"
              onPress={() => onOpenSession(session)}
            />
          ) : null}
        </View>
      ) : canStart ? (
        <View style={styles.retry}>
          <Button
            label="Start fix"
            variant="secondary"
            size="compact"
            loading={pending}
            onPress={start}
          />
        </View>
      ) : found.taskCreated ? (
        <StatusDot intent="ready" label="Task created" />
      ) : null}
    </Card>
  );
}

/** One weekly number in full: the value, eight weeks, what it comes from and how it is counted. */
export function QAMetricDetail({ data, metric }: { data: ProjectQAMetrics; metric: QAMetricKey }) {
  if (!data.metrics)
    return (
      <Text variant="body" tone="muted">
        QA has not collected this project yet.
      </Text>
    );
  const view = qaMetricDetail(metric, data.metrics, data.limited);
  return (
    <>
      <Card stacked>
        <Text variant="display">{view.value}</Text>
        <Text variant="bodySmall" tone="muted">
          {view.summary}
        </Text>
        <StatusDot
          intent={view.better === undefined ? 'unknown' : view.better ? 'ready' : 'needsSetup'}
          label={view.comparison}
        />
        {view.weeks ? (
          <WeekLine
            weeks={view.weeks}
            {...(view.axis ? { axis: view.axis } : {})}
            accessibilityLabel={`${view.label}, last eight weeks`}
          />
        ) : null}
      </Card>
      {view.byWorkflow?.length ? (
        <>
          <SectionHeader title="By workflow" />
          <Group>
            {view.byWorkflow.map((row) => (
              <Row
                key={row.workflowId}
                title={row.name}
                trailing={<Text variant="bodySmall">{row.figure}</Text>}
                answers={<ShareBar percent={row.percent} />}
              />
            ))}
          </Group>
        </>
      ) : null}
      {view.releaseWorkflows?.length ? (
        <>
          <SectionHeader title="Release workflows" />
          <Group>
            {view.releaseWorkflows.map((row) => (
              <Row key={row.workflowId} title={row.name} subtitle={row.detectedBy} />
            ))}
          </Group>
        </>
      ) : null}
      <SectionHeader title="How it is counted" />
      <View style={styles.stack}>
        {view.counting.map((line) => (
          <Text key={line} variant="bodySmall" tone="muted">
            {line}
          </Text>
        ))}
      </View>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: theme.spacing.sm },
  retry: { flexDirection: 'row' },
  fix: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.spacing.sm,
  },
}));

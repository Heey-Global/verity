import {
  QA_METRIC_KEYS,
  qaMetricDetail,
  qaMetricTiles,
  type ProjectQAMetrics,
  type QAMetricKey,
} from '@verity/mobile';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
  Button,
  Card,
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
}));

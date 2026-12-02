import { Fragment, useId, useState } from 'react';
import { View } from 'react-native';
import Svg, { Circle, Defs, Line, LinearGradient, Path, Stop } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Text } from './Text';

interface Point {
  x: number;
  y: number;
}

/** A smooth curve through the points that never overshoots a week's value. */
function curve(points: readonly Point[]): string {
  return points
    .map((point, index) => {
      const before = points[index - 1];
      if (!before) return `M${point.x.toFixed(1)} ${point.y.toFixed(1)}`;
      const middle = ((before.x + point.x) / 2).toFixed(1);
      return `C${middle} ${before.y.toFixed(1)} ${middle} ${point.y.toFixed(1)} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`;
    })
    .join(' ');
}

/**
 * A run of weekly values as a line over a faint `action` wash
 * (docs/design-system.md § 5.5e), scaled between its lowest and highest week so
 * the trend reads; the current week is the `text` dot at its end. A week
 * without data breaks the line instead of drawing a value nobody measured; a
 * week alone between such gaps is an `action` dot.
 * With `axis` it is the full chart: guide lines with their values, a dot per
 * week and the first and last week named.
 */
export function WeekLine({
  weeks,
  axis,
  accessibilityLabel,
}: {
  /** Oldest first; null is a week without data. */
  weeks: readonly (number | null)[];
  /** The scale's values, highest first, and the first and last week's names. */
  axis?: { values: readonly [string, string, string]; from: string; to: string };
  accessibilityLabel: string;
}) {
  const { theme } = useUnistyles();
  const [width, setWidth] = useState(0);
  // Gradient ids are document-wide on the web, and several lines show at once.
  const wash = `week-line-wash-${useId().replace(/[^a-zA-Z0-9_-]/gu, '')}`;
  const height = axis ? 132 : 40;
  const pad = 6;
  const measured = weeks.filter((week): week is number => week !== null);
  const low = Math.min(...measured);
  const span = Math.max(...measured) - low || 1;
  const step = (width - pad * 2) / Math.max(1, weeks.length - 1);
  const floor = height - pad;
  // One stretch per unbroken run of weeks.
  const runs: Point[][] = [];
  let run: Point[] = [];
  weeks.forEach((week, index) => {
    if (week === null) {
      if (run.length) runs.push(run);
      run = [];
    } else
      run.push({
        x: pad + index * step,
        y: measured.length === 1 ? height / 2 : pad + (1 - (week - low) / span) * (floor - pad),
      });
  });
  if (run.length) runs.push(run);
  const last = weeks[weeks.length - 1] === null ? undefined : runs[runs.length - 1]?.at(-1);
  return (
    <View style={styles.chart}>
      <View style={styles.plotRow}>
        <View
          style={[styles.plot, { height }]}
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          accessible
          accessibilityLabel={accessibilityLabel}
        >
          {width > 0 ? (
            <Svg width={width} height={height}>
              <Defs>
                <LinearGradient id={wash} x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0" stopColor={theme.colors.action} stopOpacity={0.28} />
                  <Stop offset="1" stopColor={theme.colors.action} stopOpacity={0} />
                </LinearGradient>
              </Defs>
              {axis
                ? [pad, height / 2, floor].map((y) => (
                    <Line
                      key={y}
                      x1={0}
                      x2={width}
                      y1={y}
                      y2={y}
                      stroke={theme.colors.border}
                      strokeWidth={1}
                    />
                  ))
                : null}
              {runs.map((points) => {
                const first = points[0];
                const end = points[points.length - 1];
                if (!first || !end || points.length < 2) return null;
                const d = curve(points);
                return (
                  <Fragment key={d}>
                    <Path
                      d={`${d} L${end.x.toFixed(1)} ${height} L${first.x.toFixed(1)} ${height} Z`}
                      fill={`url(#${wash})`}
                    />
                    <Path
                      d={d}
                      fill="none"
                      stroke={theme.colors.action}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </Fragment>
                );
              })}
              {/* A week between gaps has no line to sit on; the full chart dots every week anyway. */}
              {axis
                ? null
                : runs
                    .filter((points) => points.length === 1 && points[0] !== last)
                    .map(([point]) => (
                      <Circle
                        key={point!.x}
                        cx={point!.x}
                        cy={point!.y}
                        r={3}
                        fill={theme.colors.action}
                        testID="week-line-alone"
                      />
                    ))}
              {axis
                ? runs
                    .flat()
                    .map((point) => (
                      <Circle
                        key={point.x}
                        cx={point.x}
                        cy={point.y}
                        r={3}
                        fill={theme.colors.action}
                        stroke={theme.colors.surface}
                        strokeWidth={2}
                      />
                    ))
                : null}
              {last ? (
                <Circle
                  cx={last.x}
                  cy={last.y}
                  r={axis ? 5 : 4}
                  testID="week-line-current"
                  fill={theme.colors.text}
                  stroke={theme.colors.surface}
                  strokeWidth={2}
                />
              ) : null}
            </Svg>
          ) : null}
        </View>
        {axis ? (
          <View style={styles.scale}>
            {axis.values.map((value, index) => (
              <Text key={`${String(index)}-${value}`} variant="footnote">
                {value}
              </Text>
            ))}
          </View>
        ) : null}
      </View>
      {axis ? (
        <View style={styles.span}>
          <Text variant="footnote">{axis.from}</Text>
          <Text variant="footnote">{axis.to}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  chart: { gap: theme.spacing.xs },
  plotRow: { flexDirection: 'row', gap: theme.spacing.sm },
  plot: { flex: 1 },
  scale: { justifyContent: 'space-between' },
  span: { flexDirection: 'row', justifyContent: 'space-between' },
}));

import type { planProposalContent } from '@verity/mobile';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from './Icon';
import { Text } from './ui';

type Content = ReturnType<typeof planProposalContent>;

/** Bold headings, a dash or a continuation line separate a step from its detail.
 * Keep a plain step intact rather than offering an empty disclosure. */
function stepParts(step: string) {
  const bold = /^\*\*(.+?)\*\*/.exec(step);
  if (bold) {
    return {
      title: bold[1]!,
      detail: step
        .slice(bold[0].length)
        .trim()
        .replace(/^(?:[—–:]\s*|-\s+)/, ''),
    };
  }
  const split = /\n|\s[—–]\s/.exec(step);
  return split === null
    ? { title: step, detail: '' }
    : {
        title: step.slice(0, split.index).trim(),
        detail: step.slice(split.index + split[0].length).trim(),
      };
}

export function PlanSummary({
  content,
  initialOpenStep = null,
}: {
  content: Content;
  initialOpenStep?: number | null;
}) {
  const [active, setActive] = useState<number | null>(initialOpenStep);
  const { theme } = useUnistyles();
  const rows = content.steps.map((step) => {
    const { title, detail } = stepParts(step);
    return { title, lines: detail ? [detail] : [] };
  });
  if (content.criteria.length) rows.push({ title: 'Acceptance criteria', lines: content.criteria });
  return (
    <>
      {rows.length > 0 ? (
        <View>
          {rows.map(({ title, lines }, i) => {
            const criteria = i === content.steps.length;
            const open = active === i;
            const heading = (
              <View style={styles.row}>
                {criteria ? (
                  <Icon name="check-circle" size={16} color={theme.colors.textMuted} />
                ) : (
                  <Text variant="footnote" tone="action" style={styles.number}>
                    {i + 1}
                  </Text>
                )}
                <Text
                  variant="bodySmall"
                  tone={criteria ? 'muted' : 'default'}
                  style={styles.title}
                >
                  {title}
                </Text>
                {lines.length > 0 ? (
                  <Icon
                    name={open ? 'chevron-up' : 'chevron-down'}
                    size={15}
                    color={open ? theme.colors.action : theme.colors.textMuted}
                  />
                ) : null}
              </View>
            );
            return (
              <View key={i} style={styles.item}>
                {lines.length ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={criteria ? title : `Step ${String(i + 1)}. ${title}`}
                    accessibilityState={{ expanded: open }}
                    onPress={() => setActive(open ? null : i)}
                  >
                    {heading}
                  </Pressable>
                ) : (
                  heading
                )}
                {open
                  ? lines.map((line, at) => (
                      <Text key={at} variant="footnote" tone="muted" style={styles.detail}>
                        {criteria ? `• ${line}` : line}
                      </Text>
                    ))
                  : null}
              </View>
            );
          })}
        </View>
      ) : null}
      {content.mockups.length > 0 ? (
        <View style={styles.mockups}>
          <Text variant="label">Mockups</Text>
          {content.mockups.map((mockup, at) => (
            <View key={at} style={styles.row}>
              <Icon name="image" size={12} color={theme.colors.textMuted} />
              <Text variant="footnote" tone="muted" style={styles.fill}>
                {mockup}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  mockups: { gap: theme.spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    paddingVertical: theme.spacing.sm,
  },
  title: { fontFamily: theme.fonts.semibold, flex: 1 },
  fill: { flex: 1 },
  item: { borderTopColor: theme.colors.border, borderTopWidth: 1 },
  number: { minWidth: 16, textAlign: 'center', fontFamily: theme.fonts.semibold },
  detail: {
    paddingLeft: 16 + theme.spacing.sm,
    paddingRight: theme.spacing.lg,
    paddingBottom: theme.spacing.sm,
  },
}));

import { readableFields, type ReadableField, type ReadableValue } from '@verity/mobile';
import { useMemo } from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '../ui';

/**
 * Every field of a request no tool summary understands, in words: names as
 * words, values whole, lists numbered, nested values indented. Never JSON —
 * the operator decides on what they can read.
 *
 * `inline` is for a card that already scrolls its whole body (a pinned approval):
 * a bounded box of its own there would catch the swipe meant to reach the buttons.
 */
export function PermissionRequestDetails({
  input,
  inline = false,
}: {
  input: unknown;
  inline?: boolean;
}) {
  const fields = useMemo(() => readableFields(input), [input]);
  const list = (
    <View testID="permission-request-details">
      <ReadableFieldList fields={fields} />
    </View>
  );
  return inline ? (
    <View style={styles.inline} accessibilityLabel="Full request">
      {list}
    </View>
  ) : (
    <ScrollView style={styles.details} nestedScrollEnabled accessibilityLabel="Full request">
      {list}
    </ScrollView>
  );
}

export function ReadableFieldList({ fields }: { fields: readonly ReadableField[] }) {
  return (
    <View style={styles.fields}>
      {fields.map((field, index) => (
        <View key={`${String(index)}:${field.label}`} style={styles.field}>
          <Text variant="footnote" tone="muted" style={styles.label}>
            {field.label}
          </Text>
          <View style={styles.value}>
            <Value value={field.value} />
          </View>
        </View>
      ))}
    </View>
  );
}

function Value({ value }: { value: ReadableValue }) {
  if (value.kind === 'text')
    return value.code ? (
      <Text variant="code" style={styles.code} selectable>
        {value.text}
      </Text>
    ) : (
      <Text variant="bodySmall" selectable>
        {value.text}
      </Text>
    );
  if (value.kind === 'list')
    return (
      <View style={styles.list}>
        {value.items.map((item, index) => (
          <View key={index} style={styles.item}>
            <Text variant="bodySmall" tone="muted" style={styles.number}>
              {`${String(index + 1)}.`}
            </Text>
            <View style={styles.value}>
              <Value value={item} />
            </View>
          </View>
        ))}
      </View>
    );
  return (
    <View style={styles.group}>
      <ReadableFieldList fields={value.fields} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  details: { maxHeight: 240, flexGrow: 0, marginVertical: theme.spacing.sm },
  inline: { marginVertical: theme.spacing.sm },
  fields: { gap: theme.spacing.sm },
  field: { flexDirection: 'row', gap: theme.spacing.md, alignItems: 'flex-start' },
  // Level with the value's first line, whose type is a step larger.
  label: { width: 120, paddingTop: theme.spacing.xxs },
  value: { flex: 1, minWidth: 0 },
  code: {
    fontSize: theme.typography.subtitle.fontSize,
    lineHeight: theme.typography.subtitle.lineHeight,
  },
  group: {
    paddingLeft: theme.spacing.md,
    borderLeftWidth: 1,
    borderLeftColor: theme.colors.border,
  },
  list: { gap: theme.spacing.xs },
  // Numbers sit on the first line of their item, never centred beside it.
  item: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing.sm },
  number: { minWidth: 20, textAlign: 'right' },
}));

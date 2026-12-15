import type { ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '../../components/Icon';
import {
  ApprovalCard,
  Button,
  Group,
  IconButton,
  Row,
  SectionHeader,
  Text,
  TileMark,
  type Leading,
} from '../../components/ui';

const ignore = (): void => undefined;

/** The leading tile of a pending request: the subject's icon with the "asked" mark. */
export function asked(icon: IconName): Leading {
  return { icon, marks: { bottom: <TileMark tone="action" glyph="?" /> } };
}

export interface DraftAction {
  label: string;
  variant?: 'primary' | 'secondary';
  icon?: IconName;
}

/** The shared approval card with sample decisions that do nothing. */
export function DraftApprovalCard({
  leading,
  title,
  subtitle,
  status,
  expanded = true,
  actions,
  children,
}: {
  leading: Leading;
  title: string;
  subtitle: string;
  status?: { intent: 'needsSetup' | 'action'; label: string };
  expanded?: boolean;
  actions: readonly DraftAction[];
  children?: ReactNode;
}) {
  return (
    <ApprovalCard
      pinned
      leading={leading}
      title={title}
      subtitle={subtitle}
      status={status}
      expanded={expanded}
      onDismiss={ignore}
      actions={actions.map((action) => ({ ...action, onPress: ignore }))}
    >
      {children}
    </ApprovalCard>
  );
}

/** One line of explanation with the info icon, as the secret card draws it. */
export function Explanation({ icon = 'info', children }: { icon?: IconName; children: string }) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.hint}>
      <Icon name={icon} size={16} color={theme.colors.textMuted} />
      <Text variant="subtitle" tone="default" style={styles.hintText}>
        {children}
      </Text>
    </View>
  );
}

export function DetailsToggle({ open = false }: { open?: boolean }) {
  return (
    <View style={styles.start}>
      <Button
        label={open ? 'Hide all details' : 'Show all details'}
        variant="text"
        size="small"
        icon={open ? 'chevron-up' : 'chevron-down'}
        onPress={ignore}
      />
    </View>
  );
}

/** A field value as the readable view shows it: text, a list, or a group of fields. */
export type ReadableValue =
  | { text: string; code?: boolean }
  | { list: readonly string[] }
  | { fields: readonly ReadableField[] };

export interface ReadableField {
  label: string;
  value: ReadableValue;
}

/** Every field of a request, named in words, with nothing left out. */
export function ReadableFields({ fields }: { fields: readonly ReadableField[] }) {
  return (
    <View style={styles.fields}>
      {fields.map((field) => (
        <View key={field.label} style={styles.field}>
          <Text variant="footnote" tone="muted" style={styles.fieldLabel}>
            {field.label}
          </Text>
          <View style={styles.fieldValue}>
            <Value value={field.value} />
          </View>
        </View>
      ))}
    </View>
  );
}

function Value({ value }: { value: ReadableValue }) {
  if ('text' in value)
    return (
      <Text variant={value.code ? 'code' : 'bodySmall'} selectable>
        {value.text}
      </Text>
    );
  if ('list' in value)
    return (
      <View style={styles.list}>
        {value.list.map((item, index) => (
          <View key={item} style={styles.listItem}>
            <Text variant="bodySmall" tone="muted" style={styles.number}>
              {`${String(index + 1)}.`}
            </Text>
            <Text variant="bodySmall" style={styles.flex} selectable>
              {item}
            </Text>
          </View>
        ))}
      </View>
    );
  return (
    <View style={styles.group}>
      <ReadableFields fields={value.fields} />
    </View>
  );
}

/** Numbered steps, each number level with the first line of its step. */
export function NumberedSteps({ steps }: { steps: readonly string[] }) {
  return (
    <View style={styles.list}>
      {steps.map((step, index) => (
        <View key={step} style={styles.listItem}>
          <Text variant="bodySmall" tone="muted" style={styles.number}>
            {`${String(index + 1)}.`}
          </Text>
          <Text variant="bodySmall" style={styles.flex}>
            {step}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** The wide layout of a tablet: Home on the left, the session with its pinned card. */
export function TabletSession({
  title,
  context,
  prompt,
  reply,
  card,
}: {
  title: string;
  context: string;
  prompt: string;
  reply: string;
  card: ReactNode;
}) {
  return (
    <View style={styles.desktop}>
      <View style={styles.sidebar}>
        <ScrollView contentContainerStyle={styles.sidebarContent}>
          <SectionHeader title="Needs you · 2" flush />
          <Group>
            <Row
              title={title}
              subtitle={`${context} · Approval required`}
              leading={{
                icon: 'message-square',
                quiet: true,
                marks: { bottom: <TileMark tone="action" glyph="?" /> },
              }}
              navigates
              onPress={ignore}
            />
            <Row
              title="Kfz-Content Umzug"
              subtitle="Heey · Question"
              leading={{ icon: 'message-square', quiet: true }}
              navigates
              onPress={ignore}
            />
          </Group>
          <SectionHeader title="In progress · 2" flush />
          <Group>
            <Row
              title="Sicherheit nebenbei (P3)"
              subtitle="Verity · Agent working"
              leading={{ icon: 'message-square', quiet: true }}
              navigates
              onPress={ignore}
            />
            <Row
              title="Fix build storage admission"
              subtitle="Verity · Agent working"
              leading={{ icon: 'message-square', quiet: true }}
              navigates
              onPress={ignore}
            />
          </Group>
        </ScrollView>
      </View>
      <View style={styles.session}>
        <View style={styles.sessionHeader}>
          <Text variant="row">{title}</Text>
          <Text variant="footnote" tone="muted">
            {context}
          </Text>
        </View>
        <ScrollView contentContainerStyle={styles.messages}>
          <View style={styles.userMessage}>
            <Text variant="body">{prompt}</Text>
          </View>
          <Text variant="body">{reply}</Text>
        </ScrollView>
        {card}
        <View style={styles.composer}>
          <Text variant="body" tone="faint">
            Message this agent…
          </Text>
          <View style={styles.composerRow}>
            <IconButton icon="plus" accessibilityLabel="Add attachment" onPress={ignore} />
            <Text variant="bodySmall" tone="muted" style={styles.flex}>
              Claude Opus 5.5
            </Text>
            <IconButton icon="mic" accessibilityLabel="Voice message" onPress={ignore} />
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  hint: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  hintText: { flexShrink: 1 },
  start: { alignItems: 'flex-start' },
  fields: { gap: theme.spacing.sm },
  field: { flexDirection: 'row', gap: theme.spacing.md, alignItems: 'flex-start' },
  fieldLabel: { width: 120, paddingTop: theme.spacing.xxs },
  fieldValue: { flex: 1, minWidth: 0 },
  group: {
    paddingLeft: theme.spacing.md,
    borderLeftWidth: 1,
    borderLeftColor: theme.colors.border,
  },
  list: { gap: theme.spacing.xs },
  listItem: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing.sm },
  number: { minWidth: 20, textAlign: 'right' },
  flex: { flex: 1 },
  desktop: { flex: 1, flexDirection: 'row', backgroundColor: theme.colors.background },
  sidebar: { width: 420, borderRightWidth: 1, borderRightColor: theme.colors.border },
  sidebarContent: { padding: theme.spacing.lg, gap: theme.spacing.md },
  // The pinned card is bounded against this column, as in a session.
  session: { flex: 1, paddingHorizontal: theme.spacing.lg },
  sessionHeader: {
    alignItems: 'center',
    marginHorizontal: -theme.spacing.lg,
    paddingVertical: theme.spacing.md,
    gap: theme.spacing.xxs,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  messages: { paddingVertical: theme.spacing.xl, gap: theme.spacing.xl },
  userMessage: {
    alignSelf: 'flex-end',
    maxWidth: '75%',
    padding: theme.spacing.md,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  composer: {
    marginVertical: theme.spacing.lg,
    padding: theme.spacing.lg,
    gap: theme.spacing.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.card,
    backgroundColor: theme.colors.surfaceAlt,
  },
  composerRow: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
}));

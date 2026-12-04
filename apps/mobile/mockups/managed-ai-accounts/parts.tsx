import type { ProviderLimitRow } from '@verity/mobile';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AgentProviderIcon } from '../../components/AgentProviderIcon';
import { Composer } from '../../components/composer/Composer';
import { Icon } from '../../components/Icon';
import { Text } from '../../components/ui';

/** Sample data only: no server, account or credential is involved. */
export const ignore = () => undefined;

export function ProviderMark({ provider }: { provider: 'claude' | 'codex' | 'opencode' }) {
  const { theme } = useUnistyles();
  return <AgentProviderIcon provider={provider} color={theme.colors.action} size={18} />;
}

// Provider limits carry their reset as epoch seconds.
const HOUR = 3_600;
const at = (hours: number) => Math.round(Date.now() / 1000 + hours * HOUR);

/** The person's Claude accounts and their Codex account, as `/provider-limits` would report them. */
export const USAGE_ROWS: ProviderLimitRow[] = [
  {
    providerLabel: 'Claude',
    fiveHour: { status: 'allowed', window: 'five_hour', resetsAt: at(2.2), usedPercent: 38 },
    weekly: { status: 'allowed', window: 'weekly', resetsAt: at(70), usedPercent: 61 },
    account: { label: 'Max 20x', managed: true, isDefault: true },
  },
  {
    providerLabel: 'Claude',
    fiveHour: { status: 'rejected', window: 'five_hour', resetsAt: at(1.4), usedPercent: 100 },
    weekly: { status: 'allowed', window: 'weekly', resetsAt: at(98), usedPercent: 40 },
    account: { label: 'Max 5x', managed: true, isDefault: false },
  },
  {
    providerLabel: 'Claude',
    fiveHour: { status: 'allowed', window: 'five_hour', resetsAt: at(4.1), usedPercent: 4 },
    weekly: { status: 'allowed', window: 'weekly', resetsAt: at(120), usedPercent: 12 },
    account: { label: 'Pro', managed: false, isDefault: false },
  },
  {
    providerLabel: 'Codex',
    fiveHour: { status: 'allowed', window: 'five_hour', resetsAt: at(3), usedPercent: 20 },
    weekly: { status: 'allowed', window: 'weekly', resetsAt: at(60), usedPercent: 33 },
  },
];

/**
 * A session screen: transcript, the app's real Composer and, in its action row,
 * the model chip as app/session/[id].tsx draws it (EngineChip with the input
 * bar's styles), so the label reads exactly as it would in the chat.
 */
export function SessionScreen({
  chip,
  banner,
  children,
  overlay,
}: {
  chip: string;
  banner?: ReactNode;
  children: ReactNode;
  overlay?: ReactNode;
}) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.root}>
      {banner}
      <ScrollView contentContainerStyle={styles.transcript}>{children}</ScrollView>
      <View style={styles.inputBar}>
        <Composer
          value=""
          onChangeText={ignore}
          onSend={ignore}
          canSend={false}
          placeholder="Message this agent…"
          voiceState="idle"
          onMic={ignore}
          actionsLeading={
            <Pressable style={styles.chip} accessibilityRole="button">
              <Text style={styles.chipText}>{chip}</Text>
              <Icon name="chevron-down" size={18} color={theme.colors.textFaint} />
            </Pressable>
          }
        />
      </View>
      {overlay}
    </View>
  );
}

export function UserMessage({ children }: { children: string }) {
  return (
    <View style={styles.userMessage}>
      <Text variant="body">{children}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.background },
  transcript: { padding: theme.spacing.lg, gap: theme.spacing.lg },
  inputBar: { paddingHorizontal: theme.spacing.sm, paddingBottom: theme.spacing.sm },
  userMessage: {
    alignSelf: 'flex-end',
    maxWidth: '85%',
    padding: theme.spacing.md,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  // EngineChip (headerEngineChip + inputEngineChip) and its label
  // (headerMetaChip + inputEngineChipText) from app/session/[id].tsx.
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 40,
    paddingLeft: theme.spacing.sm,
    paddingRight: theme.spacing.xs,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    flexShrink: 1,
  },
  chipText: {
    color: theme.colors.textMuted,
    fontSize: theme.typography.footnote.fontSize,
    fontFamily: theme.fonts.semibold,
    paddingVertical: 1,
    overflow: 'hidden',
  },
}));

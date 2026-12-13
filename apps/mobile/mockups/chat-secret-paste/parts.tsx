import { findPastedSecrets, replacePastedSecret, type VerityClient } from '@verity/mobile';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Composer } from '../../components/composer/Composer';
import {
  PastedSecretTargetSource,
  type StoreTarget,
} from '../../components/composer/PastedSecretGuard';
import { Icon } from '../../components/Icon';
import { Text } from '../../components/ui';

/** Sample data only: no server, project or credential is involved. */
export const ignore = () => undefined;

// Assembled at runtime so no scanner mistakes the sample for a leaked key.
const SAMPLE_KEY = 'sk_' + 'live_' + 'aZ3kQ9mW2xR7tY5uP8vB4nC6';

export const MESSAGE = `Use this key for the webhook test: ${SAMPLE_KEY}`;
export const PASTED = findPastedSecrets(MESSAGE)[0]!;
export const REPLACED = replacePastedSecret(MESSAGE, SAMPLE_KEY, 'STRIPE_SECRET_KEY');

// Every Safe call stays pending, so the add sheet shows as it opens.
const pending = () => new Promise<never>(() => undefined);
export const MOCK_CLIENT = {
  safeSecrets: { hybridImportKey: pending, importKey: pending, list: pending },
} as unknown as VerityClient;

export const TARGET: StoreTarget = {
  client: MOCK_CLIENT,
  projectId: 'mockup-project',
  viewerId: 'mockup-viewer',
  names: ['OPENAI_API_KEY'],
  offerUsage: true,
  // No device key store in a mockup: the Safe's key counts as unchanged.
  checkKey: async () => false,
};

// Stable, so the guard does not read the target again on every render.
const canStore = async () => TARGET;
const cannotStore = async () => null;

/**
 * A session chat as app/session/[id].tsx draws it: the transcript, then the app's
 * real Composer with the guard. `manage` decides whether the person may store the
 * value as a project secret.
 */
export function SessionScreen({
  value = MESSAGE,
  manage = true,
  sent,
  overlay,
}: {
  value?: string;
  manage?: boolean;
  /** A message already sent, below the agent's answer. */
  sent?: string;
  overlay?: ReactNode;
}) {
  const { theme } = useUnistyles();
  return (
    <PastedSecretTargetSource.Provider value={manage ? canStore : cannotStore}>
      <View style={styles.root}>
        <ScrollView contentContainerStyle={styles.transcript}>
          <UserMessage>The Stripe webhook returns 401 on staging. Can you look?</UserMessage>
          <Text variant="body">
            The handler reads the signing key from the environment, and staging has none. I need a
            Stripe key with webhook access to test it.
          </Text>
          {sent === undefined ? null : <UserMessage>{sent}</UserMessage>}
        </ScrollView>
        <View style={styles.inputBar}>
          <Composer
            value={value}
            onChangeText={ignore}
            onSend={ignore}
            canSend={value.length > 0}
            placeholder="Message this agent…"
            voiceState="idle"
            onMic={ignore}
            secretProjectId="mockup-project"
            actionsLeading={
              <Pressable style={styles.chip} accessibilityRole="button">
                <Text style={styles.chipText}>Opus 5.5</Text>
                <Icon name="chevron-down" size={18} color={theme.colors.textFaint} />
              </Pressable>
            }
          />
        </View>
        {overlay}
      </View>
    </PastedSecretTargetSource.Provider>
  );
}

function UserMessage({ children }: { children: string }) {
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
  // EngineChip with the input bar's styles, as in app/session/[id].tsx.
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

// GitHub's return from a person's own sign-in (ADR 0023 §3), when iOS opens the
// Universal Link in the app instead of handing it to the sign-in sheet.
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Button, Text } from '../../../components/ui';
import { createVerityClient } from '../../../lib/client';
import { isConnectingMyGitHub } from '../../../lib/myGitHub';

function one(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value : '';
}

export default function GitHubUserCallback() {
  const params = useLocalSearchParams<{ code?: string; state?: string }>();
  const { theme } = useUnistyles();
  const handled = useRef(new Set<string>());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const code = one(params.code);
    const state = one(params.state);
    const key = `${state}:${code}`;
    if (handled.current.has(key)) return;
    // The sign-in sheet received the same URL and completes it; a second use
    // of the one-time code would only fail.
    if (isConnectingMyGitHub()) {
      router.replace('/settings/github-account');
      return;
    }
    const client = createVerityClient();
    if (client === null || code.length === 0 || state.length === 0) {
      setError('The GitHub sign-in is incomplete. Return to Verity and connect again.');
      return;
    }
    handled.current.add(key);
    client.people
      .completeMyGitHub({ code, state })
      .then(() => router.replace('/settings/github-account'))
      .catch((caught: unknown) =>
        setError(
          caught instanceof Error ? caught.message : 'GitHub sign-in could not be completed.',
        ),
      );
  }, [params]);

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: 'GitHub' }} />
      {error === null ? (
        <>
          <ActivityIndicator color={theme.colors.textMuted} />
          <Text variant="title">Connecting your GitHub account…</Text>
        </>
      ) : (
        <>
          <Text variant="title">GitHub connection failed</Text>
          <Text variant="body" tone="muted" accessibilityRole="alert">
            {error}
          </Text>
          <Button
            label="Back to your GitHub account"
            variant="secondary"
            onPress={() => router.replace('/settings/github-account')}
          />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: theme.spacing.md,
    padding: theme.spacing.xl,
    backgroundColor: theme.colors.background,
  },
}));

// The person's own GitHub account in a project's settings (ADR 0023 §3).
import type { MyGitHub, VerityClient } from '@verity/mobile';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { CodeHostIcon } from '../CodeHostIcon';
import { SettingsNavRow } from './SettingsChrome';

/** Loads the signed-in person's GitHub account each time the screen shows. */
export function useMyGitHub(client: VerityClient) {
  const [status, setStatus] = useState<MyGitHub>();
  const [error, setError] = useState<string>();
  const load = useCallback(() => {
    let active = true;
    client.people
      .myGitHub()
      .then((value) => {
        if (!active) return;
        setStatus(value);
        setError(undefined);
      })
      .catch((caught: unknown) => {
        if (active)
          setError(caught instanceof Error ? caught.message : 'Could not load your GitHub account');
      });
    return () => {
      active = false;
    };
  }, [client]);
  useFocusEffect(load);
  return { status, error, setStatus, setError, reload: load };
}

/** One row leading to the person's GitHub account. */
export function MyGitHubRow({ client }: { client: VerityClient }) {
  const { theme } = useUnistyles();
  const { status } = useMyGitHub(client);
  return (
    <SettingsNavRow
      icon={{ element: <CodeHostIcon provider="github" color={theme.colors.action} /> }}
      title="GitHub account"
      subtitle="Your account for pushes and pull requests"
      {...(status === undefined
        ? {}
        : {
            status: status.connected
              ? { intent: 'ready' as const, label: `@${status.login ?? 'connected'}` }
              : { intent: 'optional' as const, label: 'Not connected' },
          })}
      onPress={() => router.push('/settings/github-account')}
    />
  );
}

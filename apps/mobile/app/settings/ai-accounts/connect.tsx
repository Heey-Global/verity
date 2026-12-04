// Connecting Claude or Codex as the signed-in person's own account: the
// provider's own sign-in, with its device code, and — for Claude — the code the
// sign-in page hands back. The login belongs to this person alone.
import type { AccountSignIn, AgentLogin, AgentLoginProvider, VerityClient } from '@verity/mobile';
import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SettingsMessage, SettingsScaffold } from '../../../components/settings/SettingsChrome';
import { Button, Card, StepIntro, Text, TextField } from '../../../components/ui';
import { createVerityClient } from '../../../lib/client';

const POLL_MS = 2_000;
const NAMES: Record<AgentLoginProvider, { name: string; lead: string }> = {
  claude: { name: 'Claude', lead: 'Sign in with your Claude account.' },
  codex: { name: 'Codex', lead: 'Sign in with your ChatGPT account.' },
};

export default function ConnectProviderScreen() {
  const client = useMemo(() => createVerityClient(), []);
  const { provider, account, managed } = useLocalSearchParams<{
    provider?: string;
    /** `add` for another account, or the id of one to sign in again. */
    account?: string;
    /** `1`: the administrator signs in a managed account. */
    managed?: string;
  }>();
  if (!client || (provider !== 'claude' && provider !== 'codex')) {
    return (
      <SettingsMessage
        title="Not available"
        subtitle="Open this from AI Account."
        screenTitle="Connect"
      />
    );
  }
  const target: AccountSignIn | undefined =
    account === undefined ? undefined : account === 'add' ? 'add' : { connectionId: account };
  return (
    <ConnectProviderView
      client={client}
      provider={provider}
      target={target}
      managed={managed === '1'}
    />
  );
}

/**
 * The sign-in page's host, for the button label. Claude's authorization URL
 * runs to several hundred characters of query and would fill the screen.
 */
function signInHost(uri: string): string {
  try {
    return new URL(uri).host || 'the sign-in page';
  } catch {
    return 'the sign-in page';
  }
}

export function ConnectProviderView({
  client,
  provider,
  target,
  managed = false,
  onDone = () => router.back(),
}: {
  client: VerityClient;
  provider: AgentLoginProvider;
  /** Another account, or one to sign in again; absent: the provider's one account. */
  target?: AccountSignIn | undefined;
  /** The administrator signs in an account to hand to a team member. */
  managed?: boolean;
  onDone?: () => void;
}) {
  const { theme } = useUnistyles();
  const [login, setLogin] = useState<AgentLogin | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const attempt = useRef(0);

  // By value, so a re-render with an equal target never starts a second sign-in.
  const targetKey = target === undefined ? '' : target === 'add' ? 'add' : target.connectionId;
  const start = useCallback(() => {
    const generation = ++attempt.current;
    setError(undefined);
    setLogin(null);
    const signIn: AccountSignIn | undefined =
      targetKey === '' ? undefined : targetKey === 'add' ? 'add' : { connectionId: targetKey };
    const begin = managed
      ? client.providerAccounts.startManagedLogin(provider, signIn ?? 'add')
      : signIn === undefined
        ? client.startProviderConnectionLogin(provider)
        : client.providerAccounts.startOwnLogin(provider, signIn);
    begin
      .then((started) => {
        if (generation === attempt.current) setLogin(started);
      })
      .catch((caught: unknown) => {
        if (generation === attempt.current)
          setError(caught instanceof Error ? caught.message : 'Could not start the sign-in');
      });
  }, [client, provider, managed, targetKey]);
  useEffect(() => {
    start();
    return () => {
      attempt.current += 1;
    };
  }, [start]);

  const sessionId = login?.sessionId;
  const settled = login?.status === 'complete' || login?.status === 'failed';
  useEffect(() => {
    if (sessionId === undefined || settled) return;
    const generation = attempt.current;
    const timer = setInterval(() => {
      client
        .getProviderConnectionLogin(sessionId)
        .then((next) => {
          if (generation === attempt.current) setLogin(next);
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [client, sessionId, settled]);

  useEffect(() => {
    if (login?.status === 'complete') onDone();
  }, [login?.status, onDone]);

  const submitCode = () => {
    if (sessionId === undefined || code.trim() === '') return;
    setSubmitting(true);
    client
      .submitProviderConnectionLoginCode(sessionId, code.trim())
      .then(setLogin)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'The code was not accepted'),
      )
      .finally(() => setSubmitting(false));
  };

  const { name, lead } = NAMES[provider];
  const failed = login?.status === 'failed';
  return (
    <SettingsScaffold
      title={typeof target === 'object' ? `Sign in to ${name} again` : `Connect ${name}`}
      detail
      state={{ error, saving: false }}
      onRetry={start}
      footer={<Button label="Cancel" variant="secondary" onPress={onDone} fullWidth />}
    >
      <StepIntro headline="Connect" accent={name} lead={lead} />
      {login?.verificationUri ? (
        <Card stacked>
          <Text variant="label" tone="muted">
            1 · Open the sign-in page
          </Text>
          <Button
            label={`Open ${signInHost(login.verificationUri)}`}
            onPress={() => void Linking.openURL(login.verificationUri ?? '')}
            fullWidth
          />
          {login.userCode ? (
            <>
              <Text variant="label" tone="muted">
                2 · Enter this code
              </Text>
              <Text variant="title">{login.userCode}</Text>
              <Button
                label={copied ? 'Copied' : 'Copy code'}
                size="small"
                variant="secondary"
                onPress={() => {
                  void Clipboard.setStringAsync(login.userCode ?? '').then(() => setCopied(true));
                }}
              />
            </>
          ) : null}
          {login.needsCode ? (
            <>
              <Text variant="label" tone="muted">
                2 · Paste the code the sign-in page shows
              </Text>
              <TextField label="Code" value={code} onChangeText={setCode} literal />
              <Button
                label="Continue"
                onPress={submitCode}
                disabled={submitting || code.trim() === ''}
                fullWidth
              />
            </>
          ) : null}
        </Card>
      ) : null}
      {failed ? (
        <Card stacked>
          <Text variant="bodySmall" tone="muted">
            {login?.message ?? 'The sign-in did not complete.'}
          </Text>
          <Button label="Try again" variant="secondary" onPress={start} />
        </Card>
      ) : (
        <View style={styles.waiting}>
          <ActivityIndicator color={theme.colors.action} />
          <Text variant="bodySmall" tone="muted">
            {login?.verificationUri
              ? 'Waiting for you to confirm on the sign-in page…'
              : 'Starting the sign-in…'}
          </Text>
        </View>
      )}
    </SettingsScaffold>
  );
}

const styles = StyleSheet.create((theme) => ({
  waiting: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
}));

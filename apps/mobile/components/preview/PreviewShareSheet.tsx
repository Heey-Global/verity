import * as Clipboard from 'expo-clipboard';
import { useEffect, useRef, useState } from 'react';
import { Alert, Platform, Share, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  previewLink,
  previewLocalShare,
  type PreviewItem,
  type PublicPreviewShare,
  type VerityClient,
} from '@verity/mobile';

import { useFeatureHint } from '../FeatureHint';
import { DevServerApprovalHost } from '../project/DevServerApprovalHost';
import { PUBLIC_PREVIEW_DURATIONS } from '../project/publicPreviewShare';
import { Button, Group, IconButton, Row, SectionHeader, Sheet, Text } from '../ui';
import { createLink, localAddress, PreviewCancelled, previewErrorText } from './previewActions';
import type { Previews, PublicSharing } from './usePreviews';

/** "until 20:14", or with the day when the link outlives today. */
export function expiryLabel(expiresAt: string, now = new Date()): string {
  const expiry = new Date(expiresAt);
  const time = expiry.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (expiry.toDateString() === now.toDateString()) return `until ${time}`;
  return `until ${expiry.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

/** "482 913": groups of three are easier to read out and type. */
const pinLabel = (pin: string) => pin.replace(/(\d{3})(?=\d)/gu, '$1 ');
const hostOf = (url: string) => new URL(url).host;

function linkMessage(item: PreviewItem, link: PublicPreviewShare): string {
  return `${item.name}: ${link.publicOrigin}\nPIN: ${link.pin}\nAvailable ${expiryLabel(link.expiresAt)}`;
}

const UNAVAILABLE: Record<Exclude<PublicSharing, 'available'>, string> = {
  'premium-required': 'Links over the internet are part of Verity Premium.',
  disabled: 'Links over the internet are switched off in Verity Premium.',
  unavailable: 'Links are temporarily unavailable. Try again later.',
};

/** Hands a preview on: its address on the local network, and a link for everyone else. */
export function PreviewShareSheet({
  item,
  client,
  sessionId,
  previews,
  onClose,
  onAskHelp,
  onOpenSettings,
}: {
  item: PreviewItem;
  client: VerityClient;
  sessionId: string;
  previews: Previews;
  onClose: () => void;
  onAskHelp: ((question: string) => void) | undefined;
  onOpenSettings: () => void;
}) {
  const { state, publicSharing, refresh } = previews;
  const hint = useFeatureHint(onAskHelp, sessionId);
  const [duration, setDuration] = useState<number>(PUBLIC_PREVIEW_DURATIONS[0].seconds);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<'copy' | 'create' | 'stop'>();
  const [copied, setCopied] = useState<'local' | 'link'>();
  const [error, setError] = useState<string>();
  const closing = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    closing.current = controller;
    return () => controller.abort();
  }, []);

  const link = previewLink(sessionId, item, state.links, state.servers);
  const ready = link?.state === 'active' && link.publicOrigin !== null;
  const { source } = item;
  const localUrl =
    source.type === 'server'
      ? state.servers.find((server) => server.id === source.serverId)?.instance?.url
      : previewLocalShare(item, state.localShares)?.url;

  const run = async (kind: NonNullable<typeof busy>, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    setError(undefined);
    try {
      await work();
    } catch (caught) {
      if (!(caught instanceof PreviewCancelled)) setError(previewErrorText(caught));
    } finally {
      await refresh();
      setBusy(undefined);
    }
  };
  const copy = async (kind: 'local' | 'link', text: string) => {
    await Clipboard.setStringAsync(text);
    setCopied(kind);
    setTimeout(() => setCopied((current) => (current === kind ? undefined : current)), 1_500);
  };
  const context = () => ({ client, sessionId, signal: closing.current.signal });

  const copyLocal = () =>
    void run('copy', async () =>
      copy('local', localUrl ?? (await localAddress(context(), item)).url),
    );
  const create = () =>
    void run('create', async () => {
      if (!(await hint.confirm('preview-and-sharing'))) return;
      await createLink(context(), item, duration);
    });
  const send = (live: PublicPreviewShare) => {
    const message = linkMessage(item, live);
    // A browser without a share menu still hands both over.
    if (Platform.OS === 'web' && typeof navigator.share !== 'function')
      return void copy('link', message);
    void Share.share({ message }).catch(() => undefined);
  };
  const stop = (live: PublicPreviewShare) =>
    Alert.alert('Stop sharing?', 'The link stops working immediately.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Stop sharing',
        style: 'destructive',
        onPress: () => void run('stop', () => client.stopPublicPreviewShare(live.id)),
      },
    ]);
  const chosen = PUBLIC_PREVIEW_DURATIONS.find((option) => option.seconds === duration)!;

  return (
    <Sheet
      visible
      title={`Share ${item.name}`}
      onClose={onClose}
      footer={
        link ? (
          <Button
            label={copied === 'link' ? 'Copied' : 'Send link and PIN'}
            icon="share"
            disabled={!ready || link.pinLocked === true}
            onPress={() => send(link)}
            fullWidth
          />
        ) : publicSharing === 'available' ? (
          <Button
            label={busy === 'create' ? 'Creating link…' : 'Create link'}
            icon="link"
            loading={busy === 'create'}
            disabled={busy !== undefined}
            onPress={create}
            fullWidth
          />
        ) : publicSharing === 'unavailable' ? undefined : (
          <Button label="Open settings" variant="secondary" onPress={onOpenSettings} fullWidth />
        )
      }
    >
      <View style={styles.content}>
        <SectionHeader title="Local network" />
        <Group>
          <Row
            title={localUrl ? hostOf(localUrl) : 'Local address'}
            subtitle={
              copied === 'local'
                ? 'Copied'
                : localUrl
                  ? undefined
                  : source.type === 'server'
                    ? 'Starts when you copy it'
                    : 'Created when you copy it'
            }
            onPress={copyLocal}
            disabled={busy === 'copy'}
            accessibilityHint="Copies the address"
            action={
              <IconButton
                icon={copied === 'local' ? 'check' : 'copy'}
                accessibilityLabel={copied === 'local' ? 'Copied' : 'Copy local address'}
                disabled={busy !== undefined}
                onPress={copyLocal}
              />
            }
          />
        </Group>
        <SectionHeader title="Internet" />
        {link ? (
          <Group>
            <Row
              title={link.publicOrigin ? hostOf(link.publicOrigin) : 'Creating link…'}
              subtitle={
                copied === 'link'
                  ? 'Copied'
                  : link.pinLocked
                    ? 'Locked after wrong PINs. Stop it and create a new link.'
                    : `PIN ${pinLabel(link.pin)}`
              }
              {...(ready && !link.pinLocked
                ? {
                    onPress: () => void copy('link', linkMessage(item, link)),
                    accessibilityHint: 'Copies the link and PIN',
                    action: (
                      <IconButton
                        icon={copied === 'link' ? 'check' : 'copy'}
                        accessibilityLabel={copied === 'link' ? 'Copied' : 'Copy link and PIN'}
                        onPress={() => void copy('link', linkMessage(item, link))}
                      />
                    ),
                  }
                : {})}
            />
            <Row
              title={`Shared ${expiryLabel(link.expiresAt)}`}
              action={
                <Button
                  label="Stop"
                  accessibilityLabel="Stop sharing"
                  variant="secondary"
                  size="compact"
                  loading={busy === 'stop'}
                  disabled={busy !== undefined}
                  onPress={() => stop(link)}
                />
              }
            />
          </Group>
        ) : publicSharing !== 'available' ? (
          <Text variant="bodySmall" tone="muted">
            {UNAVAILABLE[publicSharing]}
          </Text>
        ) : choosing ? (
          <Group>
            {PUBLIC_PREVIEW_DURATIONS.map((option) => (
              <Row
                key={option.seconds}
                title={option.a11y}
                selected={option.seconds === duration}
                onPress={() => {
                  setDuration(option.seconds);
                  setChoosing(false);
                }}
              />
            ))}
          </Group>
        ) : (
          <Group>
            <Row
              title="Available for"
              subtitle="Opens with a link and PIN"
              trailing={chosen.a11y}
              navigates
              disabled={busy !== undefined}
              onPress={() => setChoosing(true)}
            />
          </Group>
        )}
        {error ? (
          <Text variant="bodySmall" tone="attention" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
      </View>
      {hint.sheet}
      <DevServerApprovalHost preview />
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing.md },
}));

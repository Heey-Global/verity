import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Linking, Modal, Platform, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  localPreviewReachable,
  previewLink,
  type PreviewItem,
  type VerityClient,
} from '@verity/mobile';

import { Icon, type IconName } from '../Icon';
import { DevServerApprovalHost } from '../project/DevServerApprovalHost';
import { Button, Text } from '../ui';
import { PreviewFrame, type PreviewContent } from './PreviewFrame';
import { PreviewShareSheet } from './PreviewShareSheet';
import {
  fixPreviewPrompt,
  localAddress,
  PreviewCancelled,
  previewErrorText,
  PreviewNotWorking,
  previewUrl,
  signedInLink,
} from './previewActions';
import type { Previews } from './usePreviews';

type ViewState =
  | { kind: 'starting' }
  | { kind: 'content'; content: PreviewContent; url: string | undefined }
  /** A browser opens apps in a tab of their own; this waits for that tap. */
  | { kind: 'ready'; url: string }
  | { kind: 'broken'; reason: string | undefined }
  | { kind: 'away' }
  | { kind: 'failed'; message: string };

function BarButton({
  icon,
  label,
  onPress,
  disabled = false,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const { theme } = useUnistyles();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={{ top: 4, bottom: 4 }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.barButton,
        disabled ? styles.disabled : null,
        pressed ? styles.pressed : null,
      ]}
    >
      <Icon name={icon} size={20} color={theme.colors.text} />
    </Pressable>
  );
}

/** One preview filling the screen: the app itself, or why it is not there. */
export function PreviewViewer({
  item,
  client,
  sessionId,
  previews,
  onClose,
  onAskAgent,
  onAskHelp,
  onOpenSettings,
}: {
  item: PreviewItem;
  client: VerityClient;
  sessionId: string;
  previews: Previews;
  onClose: () => void;
  onAskAgent: ((prompt: string) => void) | undefined;
  onAskHelp: ((question: string) => void) | undefined;
  onOpenSettings: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { theme } = useUnistyles();
  const [state, setState] = useState<ViewState>({ kind: 'starting' });
  const [attempt, setAttempt] = useState(0);
  const [sharing, setSharing] = useState(false);
  const latest = useRef({ previews, onClose });
  latest.current = { previews, onClose };

  useEffect(() => {
    const controller = new AbortController();
    const show = (next: ViewState) => {
      if (!controller.signal.aborted) setState(next);
    };
    const open = async (): Promise<void> => {
      show({ kind: 'starting' });
      const { source } = item;
      if (source.type === 'page')
        return show({
          kind: 'content',
          content: { type: 'page', previewId: source.previewId },
          url: undefined,
        });
      const address = await localAddress({ client, sessionId, signal: controller.signal }, item);
      void latest.current.previews.refresh();
      if (Platform.OS === 'web')
        return show({ kind: 'ready', url: previewUrl(address.url, item.startPage) });
      if (await localPreviewReachable({ id: address.shareId, url: address.url })) {
        const url = previewUrl(address.url, item.startPage);
        return show({ kind: 'content', content: { type: 'app', url }, url });
      }
      // Away from home a link that exists already is the way in.
      const { links, servers } = await latest.current.previews.refresh();
      const link = previewLink(sessionId, item, links, servers);
      const url = link && signedInLink(link, item.startPage);
      show(
        url
          ? { kind: 'content', content: { type: 'app', url, privateAddress: true }, url }
          : { kind: 'away' },
      );
    };
    open().catch((caught: unknown) => {
      if (caught instanceof PreviewCancelled) {
        if (!controller.signal.aborted) latest.current.onClose();
      } else if (caught instanceof PreviewNotWorking)
        show({ kind: 'broken', reason: caught.message });
      else show({ kind: 'failed', message: previewErrorText(caught) });
    });
    return () => controller.abort();
  }, [attempt, client, item, sessionId]);

  const openBrowser = async (): Promise<void> => {
    if (state.kind !== 'content') return;
    if (state.url) return void Linking.openURL(state.url).catch(() => undefined);
    // A page has no address until someone wants one outside Verity.
    try {
      const { signal } = new AbortController();
      const address = await localAddress({ client, sessionId, signal }, item);
      await Linking.openURL(address.url);
      void previews.refresh();
    } catch (caught) {
      setState({ kind: 'failed', message: previewErrorText(caught) });
    }
  };
  const retry = () => setAttempt((count) => count + 1);

  const message = (title: string, text: string, actions: ReactNode) => (
    <View style={styles.message} accessibilityLiveRegion="polite">
      <Text variant="title">{title}</Text>
      <Text variant="body" tone="muted">
        {text}
      </Text>
      {actions}
    </View>
  );
  return (
    <Modal animationType="slide" onRequestClose={onClose} presentationStyle="fullScreen">
      <View style={[styles.screen, { paddingTop: insets.top }]}>
        <View style={styles.header}>
          <View style={styles.title} pointerEvents="none">
            <Text variant="row" numberOfLines={1} accessibilityRole="header">
              {item.name}
            </Text>
          </View>
          <View style={styles.controls}>
            <BarButton icon="x" label="Close preview" onPress={onClose} />
          </View>
          <View style={styles.controls}>
            <BarButton icon="share" label="Share" onPress={() => setSharing(true)} />
            <BarButton icon="rotate-cw" label="Reload" onPress={retry} />
            {Platform.OS === 'web' ? null : (
              <BarButton
                // Safari's compass says "browser" on Apple devices and nothing elsewhere.
                icon={Platform.OS === 'ios' ? 'compass' : 'globe'}
                label="Open in browser"
                disabled={state.kind !== 'content'}
                onPress={() => void openBrowser()}
              />
            )}
          </View>
        </View>
        {state.kind === 'starting' ? (
          <View style={styles.starting} accessibilityLiveRegion="polite">
            <ActivityIndicator color={theme.colors.textMuted} />
            <Text variant="body" tone="muted">
              Starting…
            </Text>
          </View>
        ) : state.kind === 'content' ? (
          <PreviewFrame
            key={attempt}
            content={state.content}
            name={item.name}
            client={client}
            sessionId={sessionId}
            onFailed={(reason) => setState({ kind: 'broken', reason })}
          />
        ) : state.kind === 'ready' ? (
          message(
            `${item.name} is ready`,
            'It opens in a new tab.',
            <Button
              label="Open"
              icon="external-link"
              onPress={() => {
                window.open(state.url, '_blank', 'noopener');
                onClose();
              }}
            />,
          )
        ) : state.kind === 'broken' ? (
          message(
            `${item.name} isn’t working`,
            'The agent can look at the error and fix it.',
            <>
              {onAskAgent ? (
                <Button
                  label="Ask the agent to fix it"
                  icon="message-circle"
                  fullWidth
                  onPress={() => {
                    onAskAgent(fixPreviewPrompt(item, state.reason));
                    onClose();
                  }}
                />
              ) : null}
              <Button
                label="Try again"
                icon="rotate-cw"
                variant="secondary"
                fullWidth
                onPress={retry}
              />
            </>,
          )
        ) : state.kind === 'away' ? (
          message(
            'You are not on your network',
            `${item.name} runs on your Verity server. Open it at home, over your VPN or with a link.`,
            <>
              <Button label="Create link" icon="link" fullWidth onPress={() => setSharing(true)} />
              <Button
                label="Try again"
                icon="rotate-cw"
                variant="secondary"
                fullWidth
                onPress={retry}
              />
            </>,
          )
        ) : (
          message(
            `Could not open ${item.name}`,
            state.message,
            <Button
              label="Try again"
              icon="rotate-cw"
              variant="secondary"
              fullWidth
              onPress={retry}
            />,
          )
        )}
      </View>
      {sharing ? (
        <PreviewShareSheet
          item={item}
          client={client}
          sessionId={sessionId}
          previews={previews}
          onAskHelp={onAskHelp}
          onOpenSettings={onOpenSettings}
          onClose={() => {
            setSharing(false);
            // The link just made is the way in from here.
            if (state.kind === 'away') retry();
          }}
        />
      ) : (
        // An approval has to appear above this screen, not behind it.
        <DevServerApprovalHost preview />
      )}
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
  },
  title: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    // Clears the wider group on both sides, so the name stays centered.
    paddingHorizontal: 140,
  },
  controls: {
    flexDirection: 'row',
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  barButton: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.6 },
  starting: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.md,
  },
  message: {
    flex: 1,
    justifyContent: 'center',
    alignSelf: 'center',
    width: '100%',
    maxWidth: 480,
    gap: theme.spacing.md,
    padding: theme.spacing.xl,
  },
}));

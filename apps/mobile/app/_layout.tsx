import { ForegroundUpdateSync } from '../components/ForegroundUpdateSync';
import { completeMcpOAuthPopup } from '../lib/mcpOAuth';
import { startRuntimeDiagnostics, setRuntimeDiagnosticsScreen } from '../lib/runtimeDiagnostics';
import { connectWatching, purgeRetiredDiagnostics, resumeWatching } from '../lib/watching';
// Root layout mounts the provider stack (gesture handler + safe area) and the themed router
// Stack. The header colors come from the live theme via useUnistyles; the app is
// locked to the dark theme (unistyles `initialTheme: 'dark'`, not OS-adaptive).
// Component styles use StyleSheet.create.
import { VerityBubble } from '../components/VerityBubble';
import { BrowserAlertHost } from '../components/ui/BrowserAlertHost';
import { DevServerApprovalHost } from '../components/project/DevServerApprovalHost';
import { installBrowserAlerts } from '../lib/browserAlerts';
import { AppErrorBoundary } from '../components/AppErrorBoundary';
import {
  installFatalErrorCapture,
  setLastCrashRoute,
  shareCrash,
  takeUnseenCrash,
} from '../lib/lastCrash';

import { Link, Redirect, router, Stack, useGlobalSearchParams, usePathname } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  Appearance,
  Platform,
  Pressable,
  Text,
  View,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '../components/Icon';
import { ActiveMeetingOverlay } from '../components/ActiveMeetingOverlay';
import { ServerUpdateBanner } from '../components/ServerUpdateBanner';
import { ConnectionStatusBar } from '../components/ConnectionStatusBar';
import { DemoBanner } from '../components/DemoBanner';
import { startLiveMeetingSync } from '../lib/liveMeetingSync';
import { KeyCommands } from '../components/KeyCommands';
import { LiveConnectionLifecycle } from '../components/LiveConnectionLifecycle';
import { WindowControlsProbe } from '../components/WindowControls';
import { useServerUpdateNotice } from '../lib/serverUpdateBadge';
import { useIsAdministrator } from '../lib/useIsAdministrator';
import {
  serverUpdateBannerFor,
  useServerUpdateBannerDismissal,
} from '../lib/serverUpdateBannerDismissal';
import { installHardwareKeyboardDetection } from '../hardwareKeyboard';
import { useOnboardingGate } from '../hooks/useOnboardingGate';
import { restoreUnprotectedAuthToken } from '../lib/authToken';
import { applyStartupUpdate } from '../lib/automaticUpdates';
import { createVerityClient, getVerityBaseUrl, hydrateVerityBaseUrl } from '../lib/client';
import { isDemoMode, useDemoRevision } from '../lib/demoMode';
import { restoreOtherServerCredentials, useServerRevision } from '../lib/serverSwitch';
import { isDemoShowcase } from '../lib/demoShowcase';
// One subpath per weight: the package root would pull all eighteen Inter
// files (about 6 MB) into the bundle, not just the four the theme uses.
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { Inter_800ExtraBold } from '@expo-google-fonts/inter/800ExtraBold';
// The package's own hook loads through the expo-font copy the icon font already
// uses, so Inter adds no further copy of that native module.
import { useFonts } from '@expo-google-fonts/inter/useFonts';
import { adjustFontScale, hydrateFontScale } from '../lib/fontZoom';
import { prepareInstallationState } from '../lib/installationState';
import { showsMessageSearch, usesExpandedHeaderTitle } from '../lib/headerRoutes';
import { dispatchVerityShortcut, dispatchVoiceShortcut } from '../lib/voiceShortcut';
import { NO_WINDOW_CONTROLS_INSET, type WindowControlsInset } from '../lib/windowControls';

// The app is dark-only. Force the native interface style to dark AT RUNTIME so all
// system chrome — keyboard, photo picker, action sheets, alerts — renders dark
// regardless of the device's system setting. This takes effect immediately (no
// native rebuild), complementing the `userInterfaceStyle: 'dark'` build-time config
// in app.config.ts (which only applies to freshly built binaries).
if (Platform.OS !== 'web') Appearance.setColorScheme('dark');

// Keep the message of a fatal JavaScript error before the native abort erases it.
installFatalErrorCapture();

installBrowserAlerts();

// Complete the popup before setup/auth redirects can discard the OAuth callback.
completeMcpOAuthPopup();

export default function RootLayout() {
  return (
    <AppErrorBoundary>
      <RootLayoutContent />
    </AppErrorBoundary>
  );
}

/** Tell the operator once that the previous launch ended in a JavaScript crash. */
function announceLastCrash(): void {
  const record = takeUnseenCrash();
  if (record === null) return;
  Alert.alert(
    'Verity stopped unexpectedly',
    `${record.message.slice(0, 300)}\n\nThe details stay under Settings › Diagnostics.`,
    [
      { text: 'Share details', onPress: () => void shareCrash(record).catch(() => undefined) },
      { text: 'OK', style: 'cancel' },
    ],
  );
}

function RootLayoutContent() {
  useEffect(() => startRuntimeDiagnostics(), []);
  // A "Verity is watching" window outlives an app restart until it ends by itself.
  // The connection is read when the window ends, so a server switch or a late
  // hydration never stops a window on the wrong server.
  useEffect(() => {
    connectWatching({ url: getVerityBaseUrl, client: createVerityClient });
    void resumeWatching();
    void purgeRetiredDiagnostics();
  }, []);
  const { theme } = useUnistyles();
  const demoRevision = useDemoRevision();
  const serverRevision = useServerRevision();
  // Learn the iPad keyboard type app-wide (see hardwareKeyboard.ts) so opening a
  // session can autofocus the composer on the first try when a hardware keyboard is
  // attached. No-op off iPad.
  useEffect(() => installHardwareKeyboardDetection(), []);

  // Restore the persisted ⌘+/⌘−/⌘0 font zoom (see lib/fontZoom.ts). Fire-and-forget:
  // it never throws and applies the scale via UnistylesRuntime once resolved.
  useEffect(() => {
    void hydrateFontScale();
  }, []);

  // Inter (docs/design-system.md § 3). A font that fails to load is not worth a
  // locked app: text then falls back to the system font and the app continues.
  // Styles carry their weight in the Inter family name only, so in that case
  // all text renders at the system font's regular weight. The four files are
  // bundled with the app, which makes the failure path rare enough to accept.
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_600SemiBold,
    Inter_700Bold,
    Inter_800ExtraBold,
  });
  const fontsReady = fontsLoaded || fontError !== null;

  // Apply a compatible OTA update before the UI becomes interactive, then load
  // the persisted server base URL before the first app render. A successful
  // update schedules a native reload and deliberately leaves this launch behind
  // the gate; disabled/offline/current update states continue normally.
  // Robust: `hydrateVerityBaseUrl` never throws, and we resolve `hydrated` in every
  // case so a storage hiccup can't hard-lock the app behind the loader. Device
  // authorization behind a PROMPT is intentionally handled only by /unlock-device;
  // doing a biometric prompt here as well causes duplicate Face ID prompts during
  // setup. Restoring an unprotected token raises no prompt and must happen before
  // the first gate check, which routes to /unlock-device whenever it sees none.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    let active = true;
    void (async () => {
      const update = await applyStartupUpdate();
      if (update === 'reloading') return;
      const installationReady = await prepareInstallationState().then(
        () => true,
        () => false,
      );
      // If the reinstall cleanup fails, stay unpaired for this launch and retry
      // next time. Hydrating the surviving Keychain profile would reconnect to
      // the old server; keeping the app behind onboarding is the safe fallback.
      if (installationReady) {
        await hydrateVerityBaseUrl().catch(() => undefined);
        if (!isDemoMode() && Platform.OS !== 'web') {
          await restoreUnprotectedAuthToken(getVerityBaseUrl()).catch(() => undefined);
          await restoreOtherServerCredentials().catch(() => undefined);
        }
      }
      if (active) setHydrated(true);
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (hydrated) announceLastCrash();
  }, [hydrated]);

  if (!hydrated || !fontsReady) {
    return (
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.colors.background }}>
        <View
          style={[styles.gateOverlay, { backgroundColor: theme.colors.background }]}
          accessibilityLabel="Checking for updates"
        >
          <ActivityIndicator color={theme.colors.textMuted} />
        </View>
      </GestureHandlerRootView>
    );
  }

  return <HydratedRoot key={`${String(demoRevision)}:${String(serverRevision)}`} />;
}

function HydratedRoot() {
  useEffect(() => (isDemoMode() ? undefined : startLiveMeetingSync()), []);
  const { theme } = useUnistyles();
  const gate = useOnboardingGate();
  const pathname = usePathname();
  useEffect(() => {
    setRuntimeDiagnosticsScreen(pathname);
    setLastCrashRoute(pathname);
  }, [pathname]);
  const params = useGlobalSearchParams<{ id?: string; selected?: string }>();
  const handleSearchShortcut = useCallback(
    (action: 'context' | 'global' | 'close') => {
      if (action === 'close') {
        if (pathname === '/search') router.back();
        return;
      }
      const sessionId = params.id ?? params.selected;
      router.push({
        pathname: '/search',
        params: action === 'context' && sessionId ? { sessionId } : {},
      });
    },
    [params.id, params.selected, pathname],
  );
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && pathname === '/search') {
        event.preventDefault();
        handleSearchShortcut('close');
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        handleSearchShortcut(event.shiftKey ? 'global' : 'context');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSearchShortcut, pathname]);

  if (gate.status === 'checking') {
    return (
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.colors.background }}>
        <View
          style={[styles.gateOverlay, { backgroundColor: theme.colors.background }]}
          accessibilityLabel="Checking setup"
        >
          <ActivityIndicator color={theme.colors.textMuted} />
        </View>
      </GestureHandlerRootView>
    );
  }

  if (gate.redirectTo) {
    return <Redirect href={gate.redirectTo} />;
  }

  return (
    // These wrappers forward styles outside the Unistyles Babel transform.
    // Plain values keep their flex layout intact in the browser.
    <KeyCommands
      style={{ flex: 1, backgroundColor: theme.colors.background }}
      onZoom={adjustFontScale}
      onSearch={handleSearchShortcut}
      onVoice={(action) => {
        if (action === 'task') {
          dispatchVerityShortcut();
          return;
        }
        if (pathname === '/' || pathname.startsWith('/session/')) dispatchVoiceShortcut();
      }}
    >
      {!isDemoMode() ? <ForegroundUpdateSync /> : null}
      <LiveConnectionLifecycle />
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.colors.background }}>
        <SafeAreaProvider>
          {/*
            Every keyboard-aware view in the app reads this provider's context,
            including the ones inside a `Modal` — React context crosses that
            portal, which is why a sheet can avoid the keyboard here while an
            RN `KeyboardAvoidingView` inside one cannot. Without the provider
            those components degrade to plain views that quietly do nothing, so
            `keyboard-handling.test.ts` fails if it is ever dropped.
          */}
          <KeyboardProvider>
            <Stack
              screenOptions={{
                header: (props) => <AppHeader {...props} />,
                contentStyle: { backgroundColor: theme.colors.background },
              }}
            >
              <Stack.Screen
                name="index"
                options={{
                  title: 'Verity',
                }}
              />
              <Stack.Screen
                name="search"
                options={{ presentation: 'fullScreenModal', headerShown: false }}
              />
              <Stack.Screen name="session/[id]" options={{ title: 'Session' }} />
              <Stack.Screen name="meeting/[sessionId]" options={{ title: 'Live Meeting' }} />
              <Stack.Screen name="project/[id]/index" options={{ title: 'Project' }} />
              {/* Project settings mirror the Verity settings stack below: sibling
                routes under one prefix, each with the shared settings scaffold. */}
              <Stack.Screen
                name="project/[id]/settings/index"
                options={{ title: 'Project settings' }}
              />
              <Stack.Screen name="project/[id]/settings/github" options={{ title: 'GitHub' }} />
              <Stack.Screen
                name="project/[id]/settings/repository"
                options={{ title: 'Repository' }}
              />
              <Stack.Screen
                name="project/[id]/settings/services"
                options={{ title: 'Connectors' }}
              />
              <Stack.Screen name="project/[id]/settings/sandbox" options={{ title: 'Sandbox' }} />
              <Stack.Screen name="project/[id]/settings/network" options={{ title: 'Network' }} />
              <Stack.Screen
                name="project/[id]/settings/model"
                options={{ title: 'Default model' }}
              />
              <Stack.Screen name="project/[id]/settings/design" options={{ title: 'Design' }} />
              <Stack.Screen name="new" options={{ title: 'New agent' }} />
              <Stack.Screen name="new-project" options={{ title: 'New project' }} />
              {/* Settings is a flat stack of sibling routes, not a nested layout:
                a nested one would draw a second header, and `AppHeader` decides
                it is on home by `route.name === 'index'`. */}
              <Stack.Screen name="settings/index" options={{ title: 'Settings' }} />
              <Stack.Screen name="settings/github" options={{ title: 'GitHub' }} />
              <Stack.Screen name="settings/forgejo/new" options={{ title: 'Connect Forgejo' }} />
              <Stack.Screen name="settings/forgejo/[id]" options={{ title: 'Forgejo' }} />
              <Stack.Screen name="settings/google" options={{ title: 'Google' }} />
              <Stack.Screen
                name="settings/scheduling-requests"
                options={{ title: 'Scheduling requests' }}
              />
              <Stack.Screen
                name="settings/meeting-calendars"
                options={{ title: 'Meeting calendars' }}
              />
              <Stack.Screen name="settings/premium" options={{ title: 'Verity Premium' }} />
              <Stack.Screen name="settings/diagnostics" options={{ title: 'Diagnostics' }} />
              <Stack.Screen name="settings/support-report" options={{ title: 'Your report' }} />
              <Stack.Screen name="settings/design-system" options={{ title: 'Design system' }} />
              <Stack.Screen name="settings/remote-access" options={{ title: 'Verity Premium' }} />
              <Stack.Screen name="settings/secret-store" options={{ title: 'Secret store' }} />
              <Stack.Screen
                name="settings/transcription"
                options={{ title: 'Meeting transcription' }}
              />
              <Stack.Screen name="settings/tasks" options={{ title: 'Tasks' }} />
              <Stack.Screen name="settings/services/claude" options={{ title: 'Claude' }} />
              <Stack.Screen name="settings/services/codex" options={{ title: 'Codex' }} />
              <Stack.Screen name="settings/services/doppler" options={{ title: 'Doppler' }} />
              <Stack.Screen name="settings/services/index" options={{ title: 'Connectors' }} />
              <Stack.Screen
                name="settings/services/mcp/index"
                options={{ title: 'MCP connections' }}
              />
              <Stack.Screen
                name="settings/services/mcp/new"
                options={{ title: 'Add MCP connection' }}
              />
              <Stack.Screen name="settings/services/matrix/index" options={{ title: 'Matrix' }} />
              <Stack.Screen name="settings/server-update" options={{ title: 'Updates' }} />
              <Stack.Screen name="settings/backup" options={{ title: 'Backup' }} />
              <Stack.Screen name="settings/backup-test" options={{ title: 'Test restore' }} />
              <Stack.Screen name="settings/backup-options" options={{ title: 'Options' }} />
              <Stack.Screen name="settings/backup-remote" options={{ title: 'Verity Backup' }} />
              <Stack.Screen
                name="settings/backup-new-key"
                options={{ title: 'New recovery key' }}
              />
              <Stack.Screen
                name="settings/server-update-channel"
                options={{ title: 'Update channel' }}
              />
              <Stack.Screen name="settings/voice-input" options={{ title: 'Voice input' }} />
              <Stack.Screen name="settings/live-meeting-stt" options={{ title: 'Live STT test' }} />
              <Stack.Screen name="devices" options={{ title: 'Devices' }} />
              <Stack.Screen name="github-connect" options={{ title: 'GitHub' }} />
              <Stack.Screen name="unlock-device" options={{ headerShown: false }} />
              <Stack.Screen name="secure-device" options={{ headerShown: false }} />
              {/* The onboarding wizard renders its own header/progress (#320). */}
              <Stack.Screen name="onboarding" options={{ headerShown: false }} />
              {/* Spec mockups (apps/mobile/mockups); demo mode only, see the route. */}
              <Stack.Screen name="mockups/[spec]/[mockup]" options={{ title: 'Mockup' }} />
            </Stack>
            {isDemoMode() ? (
              // Product images are rendered from the showcase; the banner would
              // only have to be cropped out of every one of them.
              isDemoShowcase() ? null : (
                <DemoBanner />
              )
            ) : (
              <>
                <ActiveMeetingOverlay />
                <VerityBubble />
              </>
            )}
            <BrowserAlertHost />
            <DevServerApprovalHost />
          </KeyboardProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </KeyCommands>
  );
}

function AppHeader({
  navigation,
  route,
  options,
  back,
}: {
  navigation: { goBack: () => void };
  route: { name: string; params?: object };
  options: {
    title?: string;
    headerRight?: (props: { canGoBack: boolean; tintColor?: string }) => ReactNode;
  };
  back?: { title?: string };
}) {
  const insets = useSafeAreaInsets();
  const { theme } = useUnistyles();
  const isHome = route.name === 'index';
  const expandedTitle = usesExpandedHeaderTitle(route.name);
  // iPadOS 26 draws the window controls over the header's top-left corner without
  // reserving any safe area for them, so the row is pushed clear of whatever the
  // window's corners claim (zero everywhere else — see components/WindowControls).
  // The whole row moves, not just the buttons that are actually covered: the side
  // sections are `flex: 1`, so taking the space out of the left one alone would
  // squeeze two 44pt buttons into a third of a narrow window. The centered title
  // therefore sits half the inset right of the window's midpoint while the
  // controls are showing.
  const [windowControls, setWindowControls] =
    useState<WindowControlsInset>(NO_WINDOW_CONTROLS_INSET);
  const trackWindowControls = useCallback((next: WindowControlsInset) => {
    setWindowControls((current) =>
      current.left === next.left && current.right === next.right ? current : next,
    );
  }, []);
  const headerRowInset = useMemo(
    () => ({
      paddingLeft: theme.spacing.md + windowControls.left,
      paddingRight: theme.spacing.md + windowControls.right,
    }),
    [theme.spacing.md, windowControls.left, windowControls.right],
  );
  // Only the overview carries the update banner, and every screen renders this
  // header — so the screen tells the hook whether to poll at all rather than
  // filtering its answer afterwards.
  const pendingServerUpdate = useServerUpdateNotice(isHome);
  // Only administrators create projects; a member's tap would only be refused.
  const administrator = useIsAdministrator(isHome);
  const bannerDismissal = useServerUpdateBannerDismissal(
    pendingServerUpdate?.baseUrl ?? null,
    pendingServerUpdate?.version ?? null,
  );
  const serverUpdateBanner = serverUpdateBannerFor(pendingServerUpdate, bannerDismissal.dismissed);
  const showMessageSearch = showsMessageSearch(route.name);
  const title = options.title ?? (isHome ? 'Verity' : route.name);
  const routeParams = route.params as { id?: unknown; selected?: unknown } | undefined;
  const contextualSessionId =
    typeof routeParams?.id === 'string'
      ? routeParams.id
      : typeof routeParams?.selected === 'string'
        ? routeParams.selected
        : undefined;
  return (
    <View style={[styles.header, { paddingTop: insets.top }]}>
      <View style={[styles.headerRow, headerRowInset]}>
        <WindowControlsProbe onInset={trackWindowControls} />
        <View style={styles.headerSide}>
          {isHome ? (
            <>
              <Link href="/settings" accessibilityLabel="Verity settings" asChild>
                <Pressable
                  style={({ pressed }) => [
                    styles.headerIconButton,
                    pressed ? styles.headerPressed : null,
                  ]}
                  accessibilityRole="button"
                >
                  <Icon name="more-horizontal" size={19} color={theme.colors.textMuted} />
                </Pressable>
              </Link>
              {administrator === true ? (
                <Link href="/new-project" accessibilityLabel="New project" asChild>
                  <Pressable
                    style={({ pressed }) => [
                      styles.headerIconButton,
                      pressed ? styles.headerPressed : null,
                    ]}
                    accessibilityRole="button"
                  >
                    <Icon name="folder-plus" size={20} color={theme.colors.signature} />
                  </Pressable>
                </Link>
              ) : null}
            </>
          ) : null}
          {/* Never on the overview: home is the root of every path through the
              app, so a back button there can only point at another copy of
              itself — the "‹ Verity" that showed up whenever a screen navigated
              home with `replace` instead of `dismissTo`. Those call sites are
              fixed; this keeps the next one from reaching the header. */}
          {back && !isHome ? (
            <Pressable
              style={({ pressed }) => [styles.headerBack, pressed ? styles.headerPressed : null]}
              onPress={navigation.goBack}
              accessibilityRole="button"
              accessibilityLabel={`Back to ${back.title ?? 'previous screen'}`}
              hitSlop={8}
            >
              <Icon name="chevron-left" size={28} color={theme.colors.text} />
              {back.title && !expandedTitle ? (
                <Text style={styles.headerBackTitle} numberOfLines={1}>
                  {back.title}
                </Text>
              ) : null}
            </Pressable>
          ) : null}
        </View>
        <Text
          style={[
            styles.headerTitle,
            isHome ? styles.headerTitleHome : null,
            expandedTitle ? styles.headerTitleExpanded : null,
          ]}
          numberOfLines={1}
          accessibilityRole="header"
        >
          {title}
        </Text>
        <View style={[styles.headerSide, styles.headerSideRight]}>
          {options.headerRight?.({ canGoBack: back !== undefined, tintColor: theme.colors.text })}
          {showMessageSearch ? (
            <>
              <Link
                href={{
                  pathname: '/search',
                  params: {
                    ...(contextualSessionId ? { sessionId: contextualSessionId } : {}),
                  },
                }}
                accessibilityLabel="Search messages"
                asChild
              >
                <Pressable
                  style={({ pressed }) => [
                    styles.headerIconButton,
                    pressed ? styles.headerPressed : null,
                  ]}
                  accessibilityRole="button"
                >
                  <Icon name="search" size={19} color={theme.colors.textMuted} />
                </Pressable>
              </Link>
            </>
          ) : null}
        </View>
      </View>
      {isHome && serverUpdateBanner !== null ? (
        <ServerUpdateBanner
          version={serverUpdateBanner.version}
          problem={serverUpdateBanner.problem}
          onDismiss={serverUpdateBanner.dismissible ? bannerDismissal.dismiss : undefined}
        />
      ) : null}
      {/* Every screen with a header shows the server's reachability here, once. */}
      <ConnectionStatusBar />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  gateOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  header: {
    backgroundColor: theme.colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
  },
  headerRow: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    // Horizontal padding is applied inline (`headerRowInset`), because it also
    // carries whatever the window's corners claim.
  },
  headerSide: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
  },
  headerSideRight: {
    justifyContent: 'flex-end',
  },
  headerBack: {
    maxWidth: '100%',
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: theme.spacing.sm,
  },
  headerBackTitle: {
    flexShrink: 1,
    color: theme.colors.text,
    fontFamily: theme.fonts.semibold,
    fontSize: theme.typography.row.fontSize,
  },
  headerPressed: {
    opacity: 0.62,
  },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
    color: theme.colors.text,
    ...theme.typography.title,
  },
  headerTitleExpanded: {
    flex: 3,
  },
  // The wordmark takes only its own width, so the two sides split the rest
  // evenly and it stays centred. The overview's usage rings (its `headerRight`)
  // then centre themselves in the whole span between wordmark and search,
  // not in the right third of the row.
  headerTitleHome: {
    flex: 0,
    flexShrink: 0,
    color: theme.colors.signature,
  },
  headerIconButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.pill,
  },
}));

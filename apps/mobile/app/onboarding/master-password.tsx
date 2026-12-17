// Onboarding step 2: master password (#320, PR 2a). The real set/unlock flow that
// arms the at-rest secret cipher — the wizard cannot proceed to the GitHub step
// until the store is UNLOCKED (the GitHub PEM must decrypt to validate).
//
// Three modes, driven off GET /secret/status → secretUiMode (reused from the
// Settings screen so the rules live in exactly one place):
//   - `set`   (uninitialized): password + confirm, min-length + match validation
//              → POST /secret/init → unlocked → reveal Next.
//   - `unlock`(sealed): password → POST /secret/unlock → unlocked → reveal Next;
//              a wrong password shows an inline error and stays.
//   - `ready` (unlocked, or `unmanaged` deployment): a "done" note + Next.
// Passwords live only in this component's local state — never logged, never
// hoisted, never sent anywhere but the two POST bodies.
import { APP_HELP_TOPICS } from '@verity/events';
import {
  VerityApiError,
  MIN_MASTER_PASSWORD_LENGTH,
  isDevicePairingRequiredError,
  secretUiMode,
  validateMasterPassword,
  type VerityClient,
  type SecretStatus,
} from '@verity/mobile';
import { router, type Href, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { BiometricConsent } from '../../components/BiometricConsent';
import { OnboardingStepScaffold } from '../../components/OnboardingStepScaffold';
import {
  canUseBiometricUnlock,
  clearStoredAuthState,
  disableBiometricUnlock,
  enableBiometricUnlock,
  getAuthToken,
  isBiometricUnlockEnabled,
  refreshBiometricUnlockSecret,
  setAuthToken,
  readProtectedAuthToken,
  type ProtectedAuthTokenRead,
} from '../../lib/authToken';
import { createVerityClient, getVerityBaseUrl } from '../../lib/client';
import { KEYBOARD_BOTTOM_OFFSET } from '../../lib/keyboardOffsets';
import {
  clearPairingBootstrap,
  clearPairingSession,
  getPairingBootstrap,
} from '../../lib/pairingSession';
import { deviceLabel } from '../../lib/deviceLabel';
import { getServerProfile } from '../../lib/serverProfile';
import { safeReturnTo } from '../../lib/safeReturnTo';
import { Button, Text, TextField } from '../../components/ui';

const NEXT = { href: '/onboarding/ai-backends' } as const;

/** An inline error under the password field (docs/design-system.md § 5.3). */
type FieldError = { title: string; message: string };

const DEVICE_NOT_RECOGNIZED: FieldError = {
  title: 'Device not recognized',
  message:
    'Your password was not checked: this server no longer knows this device. Pair it again with a new code from Settings → Devices on a device that is still signed in.',
};
const BACK = '/onboarding/server-url';

export default function OnboardingMasterPassword() {
  const params = useLocalSearchParams<{ returnTo?: string }>();
  const returnTo = useMemo(() => safeReturnTo(params.returnTo, null), [params.returnTo]);
  return <MasterPasswordRoute returnTo={returnTo} />;
}

export function MasterPasswordRoute({
  returnTo,
  restartExplanation,
  onBiometricUnlock,
}: {
  returnTo: Href | null;
  restartExplanation?: string | undefined;
  /** Offered on the unlock form when this device's bearer sits behind Face ID. */
  onBiometricUnlock?: (() => void) | undefined;
}) {
  const next = returnTo ? ({ href: returnTo, label: 'Continue' } as const) : NEXT;
  const back = returnTo ?? BACK;
  const client = useMemo(() => createVerityClient(), []);
  // No server configured → nothing to arm; let the operator move on (mirrors the
  // gate's "let through when client is null" behaviour).
  if (client === null) {
    return (
      <OnboardingStepScaffold
        stepId="master-password"
        title="Master password"
        back={back}
        next={next}
      >
        <DoneNote message="No server is configured yet — you can set the master password later from Settings." />
      </OnboardingStepScaffold>
    );
  }
  return (
    <MasterPasswordStep
      client={client}
      back={back}
      next={next}
      returnTo={returnTo}
      restartExplanation={restartExplanation}
      onBiometricUnlock={onBiometricUnlock}
    />
  );
}

function MasterPasswordStep({
  client,
  back,
  next,
  returnTo,
  restartExplanation,
  onBiometricUnlock,
}: {
  client: VerityClient;
  back: Href;
  next: { href: Href; label?: string };
  returnTo: Href | null;
  restartExplanation?: string | undefined;
  onBiometricUnlock?: (() => void) | undefined;
}) {
  const { theme } = useUnistyles();
  const [status, setStatus] = useState<SecretStatus | undefined>(undefined);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldError, setFieldError] = useState<FieldError | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [fetchFailed, setFetchFailed] = useState(false);
  const [showBiometricConsent, setShowBiometricConsent] = useState(false);
  const [pendingBiometricPassword, setPendingBiometricPassword] = useState<string | null>(null);
  // The server refused this device before comparing the password; only a new
  // pairing code helps, so that way out is offered prominently.
  const [pairingRequired, setPairingRequired] = useState(false);
  // Face ID did not release this device's bearer (cancelled, face not matched,
  // keychain not readable yet). The device is still paired; sending the password
  // without its bearer would only be refused as an unpaired device.
  const [faceIdInterrupted, setFaceIdInterrupted] = useState(false);

  const refreshStatus = useCallback(() => {
    setFetchFailed(false);
    void client
      .getSecretStatus()
      .then(setStatus)
      .catch(() => {
        // Surface a retry rather than an indefinite spinner: mid-wizard the operator
        // has no Settings escape, so a transient status-fetch failure must offer a
        // way forward. If a prior status is already loaded we keep it (a background
        // refresh failing shouldn't wipe the form).
        setFetchFailed(true);
      });
  }, [client]);

  useEffect(() => refreshStatus(), [refreshStatus]);

  const needsDeviceAuthorization =
    returnTo !== null && status === 'unlocked' && getAuthToken(getVerityBaseUrl()) === null;

  const reset = () => {
    setPassword('');
    setConfirm('');
    setFieldError(undefined);
  };

  const advanceAfterUnlock = () => {
    reset();
    if (returnTo) {
      router.replace(returnTo);
      return;
    }
    router.push(NEXT.href);
  };

  const maybeAskBiometrics = (token: string | undefined, unlockedPassword: string) => {
    if (!token) {
      onUnlocked();
      return;
    }
    const baseUrl = getVerityBaseUrl();
    void Promise.all([isBiometricUnlockEnabled(baseUrl), canUseBiometricUnlock()])
      .then(([enabled, canUse]) => {
        if (!enabled && canUse) {
          setPendingBiometricPassword(unlockedPassword);
          reset();
          setShowBiometricConsent(true);
          return;
        }
        if (enabled) void refreshBiometricUnlockSecret(baseUrl, unlockedPassword);
        onUnlocked();
      })
      .catch(onUnlocked);
  };

  const onUnlocked = () => {
    reset();
    if (returnTo) {
      router.replace(returnTo);
      return;
    }
    // Re-read so the mode flips to `ready` and the Next control appears.
    refreshStatus();
  };

  const submitInit = () => {
    if (busy) return;
    const validation = validateMasterPassword(password, confirm);
    if (validation) {
      setFieldError({ title: 'Choose another password', message: validation });
      return;
    }
    setFieldError(undefined);
    setBusy(true);
    const profile = getServerProfile();
    const pairingBootstrap = profile
      ? (getPairingBootstrap(profile.serverId) ?? undefined)
      : undefined;
    void client
      .initSecretPassword(password, deviceLabel(), pairingBootstrap)
      .then((res) => {
        if (profile && pairingBootstrap) clearPairingBootstrap(profile.serverId, pairingBootstrap);
        // Store this device's minted bearer token (audit C1) when the gate is
        // active; a gate-off deployment returns no token and this is a no-op.
        if (res?.token) void setAuthToken(getVerityBaseUrl(), res.token, res.tokenId);
        maybeAskBiometrics(res?.token, password);
      })
      .catch((caught) => {
        // 409 = the `set` form is stale (a key already exists — e.g. a concurrent
        // client, or a VERITY_SECRET_KEY-managed deploy). `onUnlocked` only
        // REFETCHES and lets `secretUiMode` decide the next mode (`unlock`/`ready`/
        // `hidden`) — it never assumes we're unlocked — so every 409 sub-case
        // resolves correctly rather than sticking on the stale form.
        if (caught instanceof VerityApiError && caught.status === 409) {
          onUnlocked();
          return;
        }
        setFieldError({
          title: 'Could not set the password',
          message: caught instanceof VerityApiError ? caught.message : 'Try again.',
        });
      })
      .finally(() => setBusy(false));
  };

  // With Face ID enabled the device bearer is stored only behind Face ID, and
  // /secret/unlock refuses a request without it before comparing the password.
  // Load it first so a correct password is never rejected as an unpaired device.
  const loadProtectedBearer = async (
    pairingBootstrap: string | undefined,
  ): Promise<ProtectedAuthTokenRead> => {
    const baseUrl = getVerityBaseUrl();
    if (pairingBootstrap !== undefined || getAuthToken(baseUrl) !== null) return 'notProtected';
    if (!(await isBiometricUnlockEnabled(baseUrl))) return 'notProtected';
    return readProtectedAuthToken(baseUrl);
  };

  // `skipFaceId` sends the password without the Face ID-protected bearer. It is
  // the way out when the keychain item stays unreadable (for example after the
  // Face ID enrollment changed): the server then reports an unpaired device and
  // the form offers pairing again, instead of repeating a read that cannot succeed.
  const submitUnlock = (skipFaceId = false) => {
    if (busy) return;
    setFieldError(undefined);
    setBusy(true);
    const profile = getServerProfile();
    const pairingBootstrap = profile
      ? (getPairingBootstrap(profile.serverId) ?? undefined)
      : undefined;
    const deviceOnly = needsDeviceAuthorization;
    void (
      skipFaceId
        ? Promise.resolve<ProtectedAuthTokenRead>('notProtected')
        : loadProtectedBearer(pairingBootstrap)
    )
      .catch((): ProtectedAuthTokenRead => 'interrupted')
      .then(async (read) => {
        // The bearer is still on the device behind Face ID. Without it the server
        // refuses the password as coming from an unpaired device, which used to
        // send a paired device into "Pair again" and a second device entry.
        if (read === 'interrupted') return 'faceIdInterrupted' as const;
        setFaceIdInterrupted(false);
        // An open store needed only this device's bearer; the password has
        // nothing left to unlock, and an older Core would enroll a new device for it.
        if (read === 'loaded' && deviceOnly) return 'authorized' as const;
        return client.unlockSecret(password, deviceLabel(), pairingBootstrap);
      })
      .then((res) => {
        if (res === 'faceIdInterrupted') {
          setFaceIdInterrupted(true);
          return;
        }
        if (res === 'authorized') {
          onUnlocked();
          return;
        }
        if (profile && pairingBootstrap) clearPairingBootstrap(profile.serverId, pairingBootstrap);
        if (res?.token) void setAuthToken(getVerityBaseUrl(), res.token, res.tokenId);
        maybeAskBiometrics(res?.token, password);
      })
      .catch((caught) => {
        if (caught instanceof VerityApiError && caught.status === 401) {
          // The server refuses an unproven device BEFORE it compares the password,
          // so the two 401s mean different things to the operator: one is a typo,
          // the other no amount of retyping can fix. Reporting both as a wrong
          // password is what makes a correct password look permanently wrong.
          const pairing = isDevicePairingRequiredError(caught);
          setPairingRequired(pairing);
          setFieldError(
            pairing
              ? DEVICE_NOT_RECOGNIZED
              : {
                  title: 'Incorrect password.',
                  message: 'Check the master password and try again.',
                },
          );
          return;
        }
        setFieldError({
          title: 'Could not unlock',
          message: caught instanceof VerityApiError ? caught.message : 'Try again.',
        });
      })
      .finally(() => setBusy(false));
  };

  // A device whose credential the server no longer knows cannot be unlocked with
  // any password. Without this, the only way back was reinstalling the app.
  const pairAgain = () => {
    Alert.alert(
      'Pair this device again?',
      'This removes the sign-in and Face ID setup stored on this device for this server. Then scan a new pairing code from Settings → Devices on a device that still has access, or from the installer.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Pair again',
          style: 'destructive',
          onPress: () => {
            const baseUrl = getVerityBaseUrl();
            setBusy(true);
            setFieldError(undefined);
            void Promise.allSettled([
              baseUrl === null ? Promise.resolve() : clearStoredAuthState(baseUrl),
              clearPairingSession(),
            ])
              .then((results) => {
                if (results.some((result) => result.status === 'rejected')) {
                  setFieldError({
                    title: 'Could not remove this device’s saved sign-in',
                    message: 'Try pairing again.',
                  });
                  return;
                }
                reset();
                router.replace('/onboarding/server-url' as Href);
              })
              .finally(() => setBusy(false));
          },
        },
      ],
      { cancelable: true },
    );
  };

  const enableBiometrics = () => {
    if (busy) return;
    setBusy(true);
    void enableBiometricUnlock(getVerityBaseUrl(), pendingBiometricPassword ?? undefined)
      .then(() => advanceAfterUnlock())
      .finally(() => {
        setPendingBiometricPassword(null);
        setBusy(false);
      });
  };

  const skipBiometrics = () => {
    if (busy) return;
    setBusy(true);
    void disableBiometricUnlock(getVerityBaseUrl())
      .then(() => advanceAfterUnlock())
      .finally(() => {
        setPendingBiometricPassword(null);
        setBusy(false);
      });
  };

  // Pre-fetch → neutral spinner. Standalone unlock routes must not flash the
  // onboarding progress chrome while we determine whether the server is sealed.
  if (status === undefined) {
    const content = (
      <View style={styles.center}>
        {fetchFailed ? (
          <>
            <Text variant="subtitle" style={styles.centered}>
              Could not reach Verity. Check the connection.
            </Text>
            <Button label="Retry" variant="secondary" onPress={refreshStatus} />
          </>
        ) : (
          <ActivityIndicator color={theme.colors.text} />
        )}
      </View>
    );
    if (returnTo !== null)
      return <DeviceAuthorizationScaffold>{content}</DeviceAuthorizationScaffold>;
    return (
      <OnboardingStepScaffold stepId="master-password" title="Master password" back={back}>
        {content}
      </OnboardingStepScaffold>
    );
  }

  const mode = needsDeviceAuthorization ? 'unlock' : secretUiMode(status);

  if (showBiometricConsent) {
    const consent = (
      <BiometricConsent busy={busy} onEnable={enableBiometrics} onSkip={skipBiometrics} />
    );
    if (needsDeviceAuthorization || returnTo !== null) {
      return <DeviceAuthorizationScaffold>{consent}</DeviceAuthorizationScaffold>;
    }
    return (
      <OnboardingStepScaffold stepId="master-password" title="Secure this device" back={back}>
        {consent}
      </OnboardingStepScaffold>
    );
  }

  // `ready`/`hidden` (unlocked or unmanaged) → done. Standalone unlock
  // routes still use the device authorization chrome, never the setup wizard chrome.
  if (mode === 'ready' || mode === 'hidden') {
    const note = (
      <DoneNote
        message={
          mode === 'hidden'
            ? 'This deployment manages secrets without a master password. Nothing to set here.'
            : 'Secrets are unlocked for this device.'
        }
      />
    );
    if (returnTo !== null) return <DeviceAuthorizationScaffold>{note}</DeviceAuthorizationScaffold>;
    return (
      <OnboardingStepScaffold
        stepId="master-password"
        title="Master password"
        back={back}
        next={next}
      >
        {note}
      </OnboardingStepScaffold>
    );
  }

  const submitLabel = mode === 'set' ? 'Set master password' : 'Unlock';
  // A distinct accessible name for the unlock action (the visible label is the
  // terse "Unlock"; screen readers get the fuller phrase — mirrors Settings).
  const submitA11yLabel = mode === 'set' ? 'Set master password' : 'Unlock secret store';
  const submitAction = mode === 'set' ? submitInit : () => submitUnlock();

  const unlocking = mode === 'unlock';
  // Only a new pairing helps; unlocking again would ask for the same refused proof.
  const pairingIsTheWayOut = unlocking && returnTo !== null && pairingRequired;
  // The keyboard's return key must not bypass what the visible buttons refuse.
  const submitFromKeyboard = () => {
    if (password.length === 0 || pairingIsTheWayOut) return;
    submitAction();
  };
  const form = (
    <View style={styles.card}>
      <Text>
        {needsDeviceAuthorization
          ? 'Enter the server master password to authorize this device for this Verity server.'
          : mode === 'set'
            ? 'This protects GitHub keys, signing keys, and service tokens stored on your Verity server. Choose a password you can keep safe; Verity cannot recover it.'
            : (restartExplanation ??
              APP_HELP_TOPICS.find((topic) => topic.id === 'secrets-storage')?.emptyState)}
      </Text>

      {mode === 'set' ? (
        <Text variant="subtitle">
          Use at least {MIN_MASTER_PASSWORD_LENGTH} characters and at least 5 different characters.
        </Text>
      ) : null}

      <TextField
        label="Master password"
        value={password}
        onChangeText={setPassword}
        secret
        {...(mode === 'set' ? {} : { onSubmitEditing: submitFromKeyboard })}
        error={mode === 'set' ? undefined : fieldError}
      />

      {mode === 'set' ? (
        <TextField
          label="Confirm password"
          value={confirm}
          onChangeText={setConfirm}
          secret
          onSubmitEditing={submitAction}
          error={fieldError}
        />
      ) : null}

      {unlocking && faceIdInterrupted && !pairingIsTheWayOut ? (
        <Text variant="subtitle">
          Face ID did not confirm this device. Verity needs it to recognize this device before it
          checks your password.
        </Text>
      ) : null}

      {pairingIsTheWayOut ? null : unlocking && faceIdInterrupted ? (
        <Button
          label="Try Face ID again"
          icon="rotate-cw"
          loading={busy}
          disabled={password.length === 0}
          onPress={submitAction}
          fullWidth
        />
      ) : (
        <Button
          label={submitLabel}
          accessibilityLabel={submitA11yLabel}
          loading={busy}
          disabled={password.length === 0}
          onPress={submitAction}
          fullWidth
        />
      )}

      {unlocking && faceIdInterrupted && !pairingIsTheWayOut ? (
        <Button
          label="Continue without Face ID"
          accessibilityLabel="Continue without Face ID; this device may need to be paired again"
          variant="text"
          disabled={busy || password.length === 0}
          onPress={() => submitUnlock(true)}
          fullWidth
        />
      ) : null}

      {unlocking && onBiometricUnlock && !faceIdInterrupted && !pairingIsTheWayOut ? (
        <Button
          label="Unlock with Face ID"
          variant="secondary"
          disabled={busy}
          onPress={onBiometricUnlock}
          fullWidth
        />
      ) : null}

      {unlocking && returnTo !== null ? (
        <Button
          label="Pair this device again"
          accessibilityLabel="Pair this device again with a new pairing code"
          variant={pairingIsTheWayOut ? 'primary' : 'text'}
          disabled={busy}
          onPress={pairAgain}
          fullWidth
        />
      ) : null}
    </View>
  );

  if (returnTo !== null) {
    return <DeviceAuthorizationScaffold>{form}</DeviceAuthorizationScaffold>;
  }

  return (
    // No `next` until unlocked — the Back control stays, but the operator must set
    // or unlock before proceeding.
    <OnboardingStepScaffold stepId="master-password" title="Master password" back={back}>
      {form}
    </OnboardingStepScaffold>
  );
}

function DeviceAuthorizationScaffold({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  // Keyboard-aware: the password box is the only control here and it has to
  // stay visible while it is typed into — a masked field gives no other
  // feedback that the characters are landing.
  return (
    <KeyboardAwareScrollView
      style={styles.authRoot}
      contentContainerStyle={[styles.authContent, { paddingTop: insets.top + 32 }]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      bottomOffset={KEYBOARD_BOTTOM_OFFSET}
    >
      <Text variant="label" tone="default">
        Device authorization
      </Text>
      <Text variant="display" accessibilityRole="header">
        Unlock Verity
      </Text>
      {children}
    </KeyboardAwareScrollView>
  );
}

function DoneNote({ message }: { message: string }) {
  return (
    <View style={styles.doneCard}>
      <Text variant="label" style={styles.donePill}>
        Unlocked
      </Text>
      <Text>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  authRoot: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  authContent: {
    flexGrow: 1,
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    gap: theme.spacing.md,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.lg,
    paddingBottom: theme.spacing.xl,
  },
  centered: { textAlign: 'center' },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 120,
    gap: theme.spacing.md,
  },
  card: {
    gap: theme.spacing.sm,
    paddingVertical: theme.spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border,
  },
  doneCard: {
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderRadius: theme.radius.lg,
    backgroundColor: theme.colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
  },
  donePill: {
    alignSelf: 'flex-start',
    color: theme.colors.onAction,
    backgroundColor: theme.colors.action,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.xs,
    borderRadius: theme.radius.pill,
    overflow: 'hidden',
  },
}));

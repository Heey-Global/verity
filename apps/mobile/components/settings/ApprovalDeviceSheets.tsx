// The sheets of adding an approval device: the new device waiting for and showing the
// digits, and a registered device comparing them before it confirms with biometrics.
import { VerityApiError, type DevicePairing, type VerityClient } from '@verity/mobile';
import { useEffect, useRef, useState } from 'react';
import { AuthenticationType, supportedAuthenticationTypesAsync } from 'expo-local-authentication';
import { ActivityIndicator, Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
  addThisDevice,
  answerAndCompare,
  formatPairingDigits,
  PairingAbortedError,
  type PairingComparison,
} from '../../lib/approvalDevicePairingFlow';
import { confirmPairing } from '../../lib/approvalDevices';
import { Button, HintBox, Sheet, SuccessHero, Text } from '../ui';

/** What confirms an approval on this device, as the person knows it. */
export function useBiometricName(): string {
  const [name, setName] = useState(Platform.OS === 'ios' ? 'Face ID' : 'biometrics');
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    let current = true;
    void supportedAuthenticationTypesAsync()
      .then((types) => {
        if (current && !types.includes(AuthenticationType.FACIAL_RECOGNITION))
          if (types.includes(AuthenticationType.FINGERPRINT)) setName('Touch ID');
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  return name;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

/** The six digits both devices show, large enough to compare at a glance. */
function Digits({ digits }: { digits: string | undefined }) {
  const { theme } = useUnistyles();
  if (digits === undefined)
    return (
      <View style={styles.digitsSlot}>
        <ActivityIndicator color={theme.colors.textMuted} />
      </View>
    );
  return (
    <Text
      variant="display"
      style={styles.digits}
      accessibilityLabel={digits.split('').join(' ')}
      testID="pairing-digits"
    >
      {formatPairingDigits(digits)}
    </Text>
  );
}

type AddState =
  | { phase: 'waiting'; digits?: string }
  | { phase: 'done' }
  | { phase: 'expired' }
  | { phase: 'failed'; message: string; retryFinish?: () => void };

/**
 * The new device: asks a registered device to confirm it. Closing the sheet withdraws
 * the request; "Show new numbers" starts a fresh one.
 */
export function AddThisDeviceSheet({
  client,
  projectId,
  thisDevice,
  confirmer,
  onClose,
  onAdded,
}: {
  client: VerityClient;
  projectId: string;
  /** "iPad", "iPhone": the kind of device being added. */
  thisDevice: string;
  /** Where to confirm, e.g. "your iPhone". */
  confirmer: string;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<AddState>({ phase: 'waiting' });
  const biometrics = useBiometricName();

  useEffect(() => {
    const controller = new AbortController();
    setState({ phase: 'waiting' });
    addThisDevice(
      client,
      projectId,
      {
        waiting: () => setState({ phase: 'waiting' }),
        digits: (digits) => setState({ phase: 'waiting', digits }),
        retryFinish: (error) =>
          new Promise<boolean>((resolve) => {
            if (controller.signal.aborted) {
              resolve(false);
              return;
            }
            controller.signal.addEventListener('abort', () => resolve(false), { once: true });
            setState({
              phase: 'failed',
              message: errorText(error),
              retryFinish: () => {
                setState({ phase: 'waiting' });
                resolve(true);
              },
            });
          }),
      },
      controller.signal,
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result === 'expired') setState({ phase: 'expired' });
        else {
          setState({ phase: 'done' });
          onAdded();
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || error instanceof PairingAbortedError) return;
        setState({ phase: 'failed', message: errorText(error) });
      });
    return () => controller.abort();
    // `onAdded` is the screen's reload; a new one must not restart the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, projectId, attempt]);

  if (state.phase === 'done')
    return (
      <Sheet
        visible
        title="Secret approvals"
        onClose={onClose}
        footer={<Button label="Done" variant="secondary" fullWidth onPress={onClose} />}
      >
        <SuccessHero
          title={`This ${thisDevice} approves secrets`}
          lead={`Protected secrets can now be allowed here with ${biometrics}.`}
        />
      </Sheet>
    );

  return (
    <Sheet
      visible
      title={`Confirm this ${thisDevice} on ${confirmer}`}
      onClose={onClose}
      footer={<Button label="Cancel" variant="secondary" fullWidth onPress={onClose} />}
    >
      {state.phase === 'expired' ? (
        <HintBox
          title="The numbers expired"
          message={`Nobody confirmed them on ${confirmer} within 5 minutes, or the request was denied.`}
        >
          <Button
            label="Show new numbers"
            size="compact"
            onPress={() => setAttempt((n) => n + 1)}
          />
        </HintBox>
      ) : state.phase === 'failed' ? (
        <HintBox title={`Could not add this ${thisDevice}`} message={state.message}>
          <Button
            label="Try again"
            size="compact"
            onPress={state.retryFinish ?? (() => setAttempt((n) => n + 1))}
          />
        </HintBox>
      ) : (
        <>
          <Text tone="muted">
            Open Verity on {confirmer}, then Settings › Secret approvals. Confirm only if it shows
            the same numbers.
          </Text>
          <Digits digits={state.digits} />
          <Text variant="footnote" tone="muted">
            Waiting for {confirmer} · valid for 5 minutes
          </Text>
        </>
      )}
    </Sheet>
  );
}

type ConfirmState =
  | { phase: 'comparing'; comparison?: PairingComparison }
  | { phase: 'confirming'; comparison: PairingComparison }
  | { phase: 'expired' }
  | {
      phase: 'failed';
      message: string;
      comparison?: PairingComparison;
      /** False when the approval may have reached the relay: signing again is no retry. */
      retry?: boolean;
    };

/**
 * A registered device: answers a request, shows the digits once the new device revealed
 * its key, and signs its `device-add` only after the person confirmed matching digits.
 */
export function ConfirmDeviceSheet({
  client,
  projectId,
  request,
  ownPersonId,
  onClose,
  onConfirmed,
}: {
  client: VerityClient;
  projectId: string;
  request: DevicePairing;
  ownPersonId: string;
  onClose: () => void;
  onConfirmed: () => void;
}) {
  const [state, setState] = useState<ConfirmState>({ phase: 'comparing' });
  const biometrics = useBiometricName();
  // Set from the moment signing starts: its approval may reach the relay even if this
  // screen goes away before the reply.
  const keep = useRef(false);
  // A request for another account is taken up only on a tap: answering claims it, and
  // this device should not do that for someone else just because this screen is open.
  const foreign = request.personId !== ownPersonId;
  const [taken, setTaken] = useState(!foreign);

  // Once this device answered, no other device can take the request up. Leaving it
  // unconfirmed, however the sheet or screen closes, withdraws it, so the new device
  // learns at once and can show new numbers rather than wait out five minutes.
  useEffect(() => {
    if (!taken) return;
    const controller = new AbortController();
    let answered = false;
    let closed = false;
    const release = () =>
      void client.safeSecrets.approvalDevices.pairings.cancel(request.id).catch(() => undefined);
    answerAndCompare(client, projectId, request.id, controller.signal, () => {
      answered = true;
      if (closed) release();
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        setState(
          result === 'expired' ? { phase: 'expired' } : { phase: 'comparing', comparison: result },
        );
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || error instanceof PairingAbortedError) return;
        setState({ phase: 'failed', message: errorText(error) });
      });
    return () => {
      controller.abort();
      closed = true;
      if (answered && !keep.current) release();
    };
  }, [client, projectId, request.id, taken]);

  // Closing withdraws the request once it is this device's (see above); before, another
  // device may be confirming it, so Deny then only closes the sheet.
  const deny = onClose;
  const comparison = state.phase === 'expired' ? undefined : state.comparison;
  const confirm = () => {
    if (comparison === undefined) return;
    setState({ phase: 'confirming', comparison });
    keep.current = true;
    let sent = false;
    confirmPairing(client, projectId, comparison.answer, comparison.pairing, () => {
      sent = true;
    })
      .then(onConfirmed)
      .catch((error: unknown) => {
        // Before signing finished (a cancelled biometric check, for one) nothing was
        // sent, and a refusal took nothing in. Any other failure of a sent approval may
        // have reached the relay, where the new device is about to finish with it.
        const nothingThere =
          !sent || (error instanceof VerityApiError && error.status >= 400 && error.status < 500);
        if (nothingThere) keep.current = false;
        setState({
          phase: 'failed',
          message: errorText(error),
          comparison,
          retry: nothingThere,
        });
      });
  };

  if (!taken)
    return (
      <Sheet
        visible
        title={`Let ${request.label} approve secrets?`}
        onClose={onClose}
        footer={
          <View style={styles.actions}>
            <Button label="Show numbers" fullWidth onPress={() => setTaken(true)} />
            <Button label="Close" variant="secondary" fullWidth onPress={onClose} />
          </View>
        }
      >
        <Text tone="muted">
          Requested for another account on this server: {request.personId}. No device of that
          account approves secrets yet.
        </Text>
        <Text variant="footnote" tone="muted">
          Show the numbers only if {request.label} is with you; then no other device can confirm it.
        </Text>
      </Sheet>
    );

  return (
    <Sheet
      visible
      title={`Let ${request.label} approve secrets?`}
      onClose={onClose}
      // Not while signing: the signature is on its way to the new device.
      dismissible={state.phase !== 'confirming'}
      footer={
        // Without an answer of its own (another device answered first) this device has
        // nothing to confirm or deny.
        state.phase === 'expired' || (state.phase === 'failed' && comparison === undefined) ? (
          <Button label="Close" variant="secondary" fullWidth onPress={onClose} />
        ) : (
          <View style={styles.actions}>
            <Button
              label={`Confirm with ${biometrics}`}
              fullWidth
              disabled={
                comparison === undefined ||
                state.phase === 'confirming' ||
                (state.phase === 'failed' && state.retry === false)
              }
              loading={state.phase === 'confirming'}
              onPress={confirm}
            />
            <Button
              label="Deny"
              variant="secondary"
              fullWidth
              disabled={state.phase === 'confirming'}
              onPress={deny}
            />
          </View>
        )
      }
    >
      {state.phase === 'expired' ? (
        <HintBox
          title="This request expired"
          message="It was cancelled, or nobody confirmed it within 5 minutes."
        />
      ) : (
        <>
          <Text tone="muted">
            {comparison === undefined
              ? `Waiting for ${request.label} to show its numbers.`
              : `${request.label} must show the same numbers:`}
          </Text>
          {foreign ? (
            <Text variant="footnote" tone="muted">
              Requested for another account on this server: {request.personId}
            </Text>
          ) : null}
          <Digits digits={comparison?.digits} />
          {state.phase === 'failed' ? (
            <HintBox title="Not confirmed" message={state.message} />
          ) : (
            <Text variant="footnote" tone="muted">
              Different numbers, or you did not ask? Deny.
            </Text>
          )}
        </>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { gap: theme.spacing.sm },
  digits: { textAlign: 'center', color: theme.colors.text, paddingVertical: theme.spacing.md },
  digitsSlot: { alignItems: 'center', justifyContent: 'center', minHeight: 56 },
}));

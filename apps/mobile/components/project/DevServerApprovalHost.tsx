import {
  plaintextReasonSentence,
  spellOutBidiControls,
  type DeviceSignedApproval,
  type SecretUse,
} from '@verity/mobile';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { Modal, Platform, ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useSignedSecretApproval } from '../../hooks/useSignedSecretApproval';
import { devServerProtectedCard } from '../../lib/protectedSecrets';
import {
  currentDevServerApproval,
  subscribeDevServerApprovals,
  submitDevServerApproval,
  type DevServerApprovalRequest,
} from '../../lib/devServerApprovals';
import { SecretApprovalCard } from '../SecretApprovalCard';
import { managedServerSources, submitUnsignedServerApproval } from './managedServerApproval';
import { ApprovalCard, ApprovalFact, ApprovalFacts, HintBox, Row, Text } from '../ui';

/** Present from the active native modal when the preview sheet is open. */
export function DevServerApprovalHost({ preview = false }: { preview?: boolean }) {
  const request = useSyncExternalStore(
    useCallback(
      (listener: () => void) => subscribeDevServerApprovals(listener, preview),
      [preview],
    ),
    currentDevServerApproval,
    () => undefined,
  );
  if (request === undefined || Boolean(request.options.preview) !== preview) return null;
  return devServerProtectedCard(request.server) ? (
    <DevServerApproval key={request.server.id} request={request} />
  ) : (
    <UnsignedApproval key={request.server.id} request={request} />
  );
}

function UnsignedApproval({ request }: { request: DevServerApprovalRequest }) {
  const { seen, options, delivery, resolve } = request;
  const cancel = () => {
    if (!request.submitting) resolve(null);
  };
  const bindings = new Map<string, string[]>();
  for (const { secretAlias, env } of seen.secretBindings ?? []) {
    const variables = bindings.get(secretAlias) ?? [];
    variables.push(env);
    bindings.set(secretAlias, variables);
  }
  const exposed = delivery?.filter((entry) => entry.delivery === 'plaintext').length ?? 0;
  return (
    <Modal transparent animationType="fade" onRequestClose={cancel}>
      <View style={styles.backdrop} accessibilityViewIsModal onAccessibilityEscape={cancel}>
        <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
          <ApprovalCard
            collapsible={false}
            leading={{ icon: seen.secretBindings ? 'lock' : 'server' }}
            title={options.title}
            actions={[
              { label: 'Cancel', disabled: request.submitting, onPress: cancel },
              {
                label: exposed > 0 ? options.action + ' and share credentials' : options.action,
                variant: 'primary',
                disabled: request.submitting,
                loading: request.submitting,
                onPress: () => void submitUnsignedServerApproval(request),
              },
            ]}
            footer={
              <>
                <Text variant="subtitle" tone="attention">
                  {options.warning}
                </Text>
                {exposed > 0 ? (
                  <Text variant="subtitle" tone="attention" accessibilityRole="alert">
                    {exposed === delivery?.length
                      ? 'The program can read, copy, and save these credentials.'
                      : 'The program can read, copy, and save credentials marked for direct access.'}
                  </Text>
                ) : null}
              </>
            }
          >
            <ApprovalFacts>
              <ApprovalFact
                icon="server"
                label={spellOutBidiControls(seen.command)}
                detail={
                  seen.workdir === '.'
                    ? 'In the worktree'
                    : spellOutBidiControls('In ' + seen.workdir)
                }
              />
              {[...bindings].map(([secretAlias, variables]) => {
                const env = variables.join(', ');
                const entry = delivery?.find((candidate) => candidate.reference === secretAlias);
                return (
                  <ApprovalFact
                    key={secretAlias}
                    icon={entry?.delivery === 'placeholder' ? 'shield' : 'lock'}
                    identifiers
                    label={spellOutBidiControls(
                      secretAlias === env ? secretAlias : secretAlias + ' → ' + env,
                    )}
                    detail={
                      entry?.delivery === 'plaintext'
                        ? 'Direct access · ' + plaintextReasonSentence(entry.reason)
                        : entry?.delivery === 'placeholder'
                          ? 'Placeholder → ' + entry.destinations.join(', ')
                          : undefined
                    }
                  />
                );
              })}
            </ApprovalFacts>
            {seen.secretBindings ? (
              <Text variant="footnote" tone="muted">
                {spellOutBidiControls(managedServerSources(seen))}
              </Text>
            ) : null}
          </ApprovalCard>
        </ScrollView>
      </View>
    </Modal>
  );
}

function DevServerApproval({ request }: { request: DevServerApprovalRequest }) {
  const { server, seen, client, sessionId, approve, resolve } = request;
  const card = useMemo(() => devServerProtectedCard(server), [server]);
  const delivery = request.delivery;
  const use = useCallback((): SecretUse => {
    if (delivery === null)
      throw new Error('Update the app to see how this server receives its secrets.');
    return {
      kind: 'dev-server',
      request: {
        serverId: server.id,
        command: seen.command,
        workdir: seen.workdir,
        secretBindings: seen.secretBindings ?? server.secretBindings,
        delivery,
      },
    };
  }, [delivery, seen, server]);
  const submit = useCallback(
    async (deviceApproval: DeviceSignedApproval, options: { plaintext?: boolean }) => {
      await submitDevServerApproval(request, () =>
        client.approveManagedDevServer(sessionId, server.id, seen, {
          ...approve,
          deviceApproval,
          ...(options.plaintext ? { plaintextAcknowledged: true as const } : {}),
        }),
      );
    },
    [approve, client, request, seen, server.id, sessionId],
  );
  const signed = useSignedSecretApproval(card, use, submit);
  const deny = () => {
    if (!signed.deciding && !request.submitting) resolve(null);
  };
  return (
    <Modal transparent animationType="fade" onRequestClose={deny}>
      <View style={styles.backdrop} accessibilityViewIsModal onAccessibilityEscape={deny}>
        <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
          <SecretApprovalCard
            rawCommand={seen.command}
            sourceDescription={managedServerSources(seen)}
            title={`Start ${server.name}`}
            request={{
              tool: 'verity_secret_run',
              input: {
                command: seen.command.split(/\s+/u),
                secrets: seen.secretBindings ?? server.secretBindings,
                secretDelivery: delivery,
              },
            }}
            pendingDetails={
              signed.unavailable !== undefined ? (
                <HintBox
                  title={
                    Platform.OS === 'web' ? 'Approve in the Verity app' : 'Cannot approve here'
                  }
                  message={`This server uses a protected secret. ${
                    Platform.OS === 'web'
                      ? 'Start it from the Verity app on a device that approves secrets.'
                      : signed.unavailable
                  }`}
                />
              ) : (
                <>
                  {signed.error !== undefined ? (
                    <HintBox title="Not approved" message={signed.error} />
                  ) : null}
                  {request.options.warning ? (
                    <Text variant="subtitle" tone="attention">
                      {request.options.warning}
                    </Text>
                  ) : null}
                  <Row
                    leading={{ icon: 'clock' }}
                    title="Starts and restarts for 12 hours"
                    subtitle={`In ${seen.workdir === '.' ? 'the worktree' : seen.workdir}, then Face ID asks again`}
                  />
                </>
              )
            }
            actions={{
              signed: true,
              onceOnly: true,
              allowLabel: 'Approve',
              allowUnavailable: signed.unavailable !== undefined,
              // Signed and on its way: a Deny now would not stop the approval.
              disabled: signed.deciding || request.submitting,
              deciding: signed.deciding || request.submitting,
              allow: () => signed.allow(),
              allowPlaintext: () => signed.allow({ plaintext: true }),
              deny,
            }}
          />
        </ScrollView>
      </View>
      {signed.sheet}
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  scroll: { flexGrow: 0, flexShrink: 1 },
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    padding: theme.spacing.lg,
    backgroundColor: theme.colors.scrim,
  },
}));

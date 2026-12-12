import {
  secretDeliveryOf,
  type DeviceSignedApproval,
  type ManagedDevServer,
  type SecretUse,
} from '@verity/mobile';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { Modal, Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useSignedSecretApproval } from '../../hooks/useSignedSecretApproval';
import { devServerProtectedCard } from '../../lib/protectedSecrets';
import {
  currentDevServerApproval,
  subscribeDevServerApprovals,
  type DevServerApprovalRequest,
} from '../../lib/devServerApprovals';
import { SecretApprovalCard } from '../SecretApprovalCard';
import { HintBox, Row } from '../ui';

/** Each secret's delivery as the server view reports it; undefined when unreadable. */
function deliveryOf(server: ManagedDevServer) {
  const delivery = secretDeliveryOf(
    server.secretDelivery,
    server.secretBindings.map((binding) => binding.secretAlias),
  );
  return delivery === null || delivery === 'unreadable' ? undefined : delivery;
}

/** Shows the approval card of a dev server with protected secrets, for the whole app. */
export function DevServerApprovalHost() {
  const request = useSyncExternalStore(
    subscribeDevServerApprovals,
    currentDevServerApproval,
    () => undefined,
  );
  if (request === undefined) return null;
  return <DevServerApproval key={`${request.sessionId}:${request.server.id}`} request={request} />;
}

function DevServerApproval({ request }: { request: DevServerApprovalRequest }) {
  const { server, seen, client, sessionId, approve, resolve } = request;
  const card = useMemo(() => devServerProtectedCard(server), [server]);
  const delivery = useMemo(() => deliveryOf(server), [server]);
  const use = useCallback((): SecretUse => {
    if (delivery === undefined)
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
  }, [delivery, seen, server.id]);
  const submit = useCallback(
    async (deviceApproval: DeviceSignedApproval, options: { plaintext?: boolean }) =>
      resolve(
        await client.approveManagedDevServer(sessionId, server.id, seen, {
          ...approve,
          deviceApproval,
          ...(options.plaintext ? { plaintextAcknowledged: true as const } : {}),
        }),
      ),
    [approve, client, resolve, seen, server.id, sessionId],
  );
  const signed = useSignedSecretApproval(card, use, submit);
  const deny = () => {
    if (!signed.deciding) resolve(null);
  };
  return (
    <Modal transparent animationType="fade" onRequestClose={deny}>
      <View style={styles.backdrop} accessibilityViewIsModal onAccessibilityEscape={deny}>
        <SecretApprovalCard
          title={`Start ${server.name}`}
          request={{
            tool: 'verity_secret_run',
            input: {
              command: seen.command.split(/\s+/u),
              secrets: seen.secretBindings ?? server.secretBindings,
              secretDelivery: server.secretDelivery,
            },
            secretSource: { project: '', config: '', builtin: true },
          }}
          pendingDetails={
            signed.unavailable !== undefined ? (
              <HintBox
                title={Platform.OS === 'web' ? 'Approve in the Verity app' : 'Cannot approve here'}
                message={`This server uses a protected secret. ${
                  Platform.OS === 'web'
                    ? 'Start it from the Verity app on a device that approves secrets.'
                    : signed.unavailable
                }`}
              />
            ) : signed.error !== undefined ? (
              <HintBox title="Not approved" message={signed.error} />
            ) : (
              <Row
                leading={{ icon: 'clock' }}
                title="Starts and restarts for 12 hours"
                subtitle={`In ${seen.workdir === '.' ? 'the worktree' : seen.workdir}, then Face ID asks again`}
              />
            )
          }
          actions={{
            signed: true,
            onceOnly: true,
            allowLabel: 'Approve',
            allowUnavailable: signed.unavailable !== undefined,
            // Signed and on its way: a Deny now would not stop the approval.
            disabled: signed.deciding,
            deciding: signed.deciding,
            allow: () => signed.allow(),
            allowPlaintext: () => signed.allow({ plaintext: true }),
            deny,
          }}
        />
      </View>
      {signed.sheet}
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    padding: theme.spacing.lg,
    backgroundColor: theme.colors.scrim,
  },
}));

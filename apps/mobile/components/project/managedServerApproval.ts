import {
  requestDevServerApproval,
  submitDevServerApproval,
  type DevServerApprovalRequest,
} from '../../lib/devServerApprovals';
import { devServerProtectedCard, unreadableSecretApproval } from '../../lib/protectedSecrets';
import {
  plaintextReasonSentence,
  secretDeliveryOf,
  type ManagedDevServer,
  type SecretDeliveryEntry,
  type VerityClient,
} from '@verity/mobile';

/** Capture the displayed values before opening a confirmation dialog. */
export function managedServerApproval(server: ManagedDevServer) {
  if (server.secretBindings.length > 0 && !server.providerSnapshot)
    throw new Error(
      'The secret provider cannot be verified. Refresh or update Verity before approving.',
    );
  return {
    command: server.command,
    workdir: server.workdir,
    ...(server.secretBindings.length > 0
      ? {
          secretBindings: server.secretBindings.map((binding) => ({ ...binding })),
          providerSnapshot: {
            ...server.providerSnapshot!,
            ...(server.providerSnapshot!.sources === undefined
              ? {}
              : { sources: server.providerSnapshot!.sources.map((source) => ({ ...source })) }),
          },
        }
      : {}),
  };
}

/** How each secret reaches the server, as the Server reports it; null on an older one. */
function managedServerDelivery(server: ManagedDevServer) {
  if (server.secretBindings.length === 0) return null;
  const references = server.secretBindings.map((binding) => binding.secretAlias);
  const delivery = secretDeliveryOf(server.secretDelivery, references);
  // Read as absent, it could hide plaintext the dialog then would not warn about.
  if (delivery === 'unreadable')
    throw new Error('Update the app to see how this server receives its secrets.');
  return delivery;
}

/** The dialog for opening a managed server on the local network. */
export function networkApproval(name: string) {
  return {
    title: `Allow ${name} on your network?`,
    action: 'Allow',
    warning: 'Anyone on your network can open it while it runs.',
  };
}

/**
 * Shows the approval dialog for what the operator saw and approves exactly that; null when
 * they cancel. The answer confirms the plaintext warning (ADR 0036) only when the dialog
 * showed one, since an older Server refuses the field.
 */
export async function confirmAndApproveManagedServer(
  client: Pick<VerityClient, 'approveManagedDevServer'>,
  sessionId: string,
  server: ManagedDevServer,
  seen: ReturnType<typeof managedServerApproval>,
  options: { title: string; action: string; warning: string; preview?: boolean },
  approve: { local?: boolean } = {},
) {
  // Protected secrets are approved on their card with Face ID (ADR 0038); a card this
  // app cannot read may hide one.
  if (unreadableSecretApproval({ secretApproval: server.secretApproval }))
    throw new Error('Update the app to approve this server. Nothing was approved.');
  const delivery = managedServerDelivery(server);
  return requestDevServerApproval({
    client,
    sessionId,
    server,
    seen,
    approve,
    options,
    delivery,
  });
}

/** Approves what the card showed; `scope` only goes to a Server that offers these answers. */
export async function submitUnsignedServerApproval(
  request: DevServerApprovalRequest,
  scope?: 'once' | 'session',
) {
  const { server, client, sessionId, seen, approve, delivery } = request;
  try {
    await submitDevServerApproval(request, async () => {
      if (devServerProtectedCard(server) !== undefined)
        throw new Error('This server requires a signed approval.');
      const plaintext = delivery?.some((entry) => entry.delivery === 'plaintext') === true;
      return client.approveManagedDevServer(sessionId, server.id, seen, {
        ...approve,
        ...(plaintext ? { plaintextAcknowledged: true as const } : {}),
        ...(scope !== undefined && server.allowOnce === true ? { scope } : {}),
      });
    });
  } catch (error) {
    request.fail(error);
  }
}

/** Mirrors the Server's marker for built-in secrets among a managed server's sources. */
const BUILTIN_SOURCE_CONNECTION_ID = 'verity-safe';

export function managedServerSources(seen: ReturnType<typeof managedServerApproval>) {
  if (!seen.secretBindings?.length) return '';
  const snapshot = seen.providerSnapshot!;
  const onlyBuiltin = snapshot.sources?.every(
    ({ connectionId, project }) =>
      connectionId === BUILTIN_SOURCE_CONNECTION_ID && project === 'Verity',
  );
  if (onlyBuiltin && snapshot.sources?.length) return 'Stored in Verity';
  const sources =
    snapshot.sources?.map(({ project, config, connectionId, connectionLabel, workplaceSlug }) => {
      const clean = (value: string) => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim();
      const name = clean(connectionLabel ?? '') || 'Connection';
      const identity = workplaceSlug ? `workplace ${clean(workplaceSlug)}` : clean(connectionId);
      // A built-in secret (ADR 0035) is listed under its name; the Server marks it with
      // this connection id and keeps the Doppler shape for older apps.
      if (connectionId === BUILTIN_SOURCE_CONNECTION_ID && project === 'Verity')
        return `${clean(config)} · Stored in Verity`;
      return `Doppler · ${clean(project)} / ${clean(config)} · ${name} (${identity})`;
    }) ??
    new Set(
      seen.secretBindings.map(({ secretAlias }) =>
        secretAlias.includes('/')
          ? `Doppler · ${secretAlias.split('/').slice(0, 2).join(' / ')}`
          : `Doppler · ${snapshot.project} / ${snapshot.config}`,
      ),
    );
  return [...sources].join(', ');
}

export function managedServerSecretDescription(
  seen: ReturnType<typeof managedServerApproval>,
  delivery: readonly SecretDeliveryEntry[] | null = null,
) {
  if (!seen.secretBindings?.length) return '';
  const sources = managedServerSources(seen);
  const from = `From: ${sources}`;
  if (delivery !== null) {
    // One line per secret saying how it reaches the program, then who can read what.
    const lines = seen.secretBindings.map(({ secretAlias, env }) => {
      const entry = delivery.find((candidate) => candidate.reference === secretAlias);
      const how =
        entry?.delivery === 'placeholder'
          ? `\nPlaceholder → ${entry.destinations.join(', ')}`
          : entry?.delivery === 'plaintext'
            ? `\nPlaintext · ${plaintextReasonSentence(entry.reason)}`
            : '';
      return `${secretAlias} → ${env}${how}`;
    });
    const plaintext = delivery.flatMap((entry) =>
      entry.delivery === 'plaintext' ? [entry.reference] : [],
    );
    return `\n\nSecrets\n${lines.join('\n')}\n${from}${
      plaintext.length > 0
        ? `\n\nThe program can read, copy, and save the actual value of ${plaintext.join(', ')}.`
        : ''
    }`;
  }
  return `\n\nSecrets: ${seen.secretBindings.map((binding) => `${binding.secretAlias} → ${binding.env}`).join(', ')}\nFrom: ${sources}`;
}

export const previewApprovalOptions = (
  server: ManagedDevServer,
  action: string,
  mode: 'local' | 'online',
) => ({
  preview: true,
  title: mode === 'local' ? `Allow ${server.name} locally?` : `Share ${server.name} online?`,
  action,
  warning:
    mode === 'local'
      ? 'Anyone on your network can open it without a PIN while it runs.'
      : 'Anyone with the public link and its PIN can open it while it runs.',
});

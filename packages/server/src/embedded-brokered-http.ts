import type {
  Database,
  EventStore,
  ManagedDevServerInstanceRecord,
  ManagedDevServerSecretBinding,
  ProjectRecord,
} from '@verity/store';
import { createTripCanaries } from './safe-canary-trip.js';
import type { ManagedDevServerRuntime } from './managed-dev-server-options.js';
import type { Kysely } from 'kysely';
import type { createStoreDopplerCredentials, DopplerPerson } from './doppler-credential.js';
import { createSafeStorageClient, createSecretAccess, listSecretNames } from './secret-access.js';
import {
  assertBuiltinSnapshotUsage,
  createBuiltinSecretReader,
  listProjectSecretSources,
} from './project-secret-sources.js';
import { dopplerBindingsOf, isBuiltinSource } from './doppler-secret-reference.js';
import { createSafeApprovalDeviceClient } from './safe-approval-device-routes.js';
import { createSafeEmergencyClient } from './safe-emergency-routes.js';
import { createDefaultDopplerNames, type SafeSecretRouteDeps } from './safe-secret-routes.js';
import { createPostgresSecretAuditLog } from './secret-audit-log.js';
import { createBrokeredHttpConsumptionStore } from './brokered-http-consumption.js';
import { createSignedApprovalHold } from './signed-secret-approvals.js';
import { createBrokeredHttpGrantStore } from './brokered-http-grants.js';
import {
  brokeredDopplerBindingId,
  currentDopplerGrantBindingIds,
} from './brokered-doppler-binding.js';
import {
  createBrokeredHttpTool,
  referencedSnapshot,
  type BrokeredHttpProjectBinding,
} from './brokered-http-tool.js';
import { secretHttpSocketPath } from '@verity/vault';
import type { EmbeddedServerConfig } from './embedded-types.js';
import { createSecretDestinationPolicy } from './secret-destination-policy.js';
import { createSecretDestinationApprovals } from './secret-destination-approvals.js';
import { createSecretPlaceholderLeases } from './secret-placeholder-leases.js';
import {
  createSecretPlaceholders,
  createTrustedCliPlaceholders,
} from './trusted-cli-placeholders.js';
import { createManagedDevServerPlaceholders } from './managed-dev-server-placeholders.js';
import { createManagedDevServerDeviceApproval } from './managed-dev-server-device-approval.js';
import {
  createManagedDevServerSecretResolver,
  managedDevServerDeliverySnapshot,
} from './managed-dev-server-secrets.js';
import { resolveTurnSandbox } from './turn-sandbox.js';
import { requestRunnerSupervisor } from '@verity/session';
import { join } from 'node:path';

export function createEmbeddedBrokeredHttp(
  db: Kysely<Database>,
  eventStore: Pick<
    EventStore,
    | 'projectDopplerBindings'
    | 'safeSecrets'
    | 'hasProjectPermission'
    | 'projectSandboxes'
    | 'projectTeam'
    | 'secretDestinations'
    | 'getClaudeEgressClientCert'
    | 'managedDevServers'
  >,
  dopplerCredentialFor: ReturnType<typeof createStoreDopplerCredentials>,
  dopplerPersonId: (person: DopplerPerson) => Promise<string | null>,
  config: Pick<EmbeddedServerConfig, 'agentGatewayControlSocket' | 'dataVolumeRoot'> &
    Partial<Pick<EmbeddedServerConfig, 'dataDir' | 'workspacesDir'>>,
) {
  const brokeredHttpConsumptions = createBrokeredHttpConsumptionStore(db);
  const brokeredHttpGrants = createBrokeredHttpGrantStore(db, {
    requireCurrentDopplerBinding: true,
  });
  /** The project's secret sources: built-in secrets (ADR 0035) and Doppler bindings
   *  (ADR 0031); empty when it has neither. */
  const getBrokeredProjectBindings = async (
    projectId: string,
  ): Promise<readonly BrokeredHttpProjectBinding[]> =>
    (await listProjectSecretSources(eventStore, projectId)).map((source) =>
      isBuiltinSource(source)
        ? source
        : {
            id: source.id,
            connectionId: source.connectionId,
            ...(source.tokenRevision === undefined ? {} : { tokenRevision: source.tokenRevision }),
            dopplerProject: source.dopplerProject,
            dopplerConfig: source.dopplerConfig,
            isDefault: source.isDefault,
          },
    );
  const authorizeBuiltinSnapshot = async (
    projectId: string,
    snapshot: ReturnType<typeof referencedSnapshot>,
    person: DopplerPerson,
  ) => {
    if (snapshot.bindings.some((binding) => 'storage' in binding))
      return assertBuiltinSnapshotUsage(
        eventStore,
        projectId,
        snapshot,
        await dopplerPersonId(person),
      );
  };
  const authorizeBuiltinSecrets = async (
    projectId: string,
    bindings: readonly { secretAlias: string }[],
    resolvePerson: () => Promise<string | null>,
  ) => {
    if (bindings.length === 0) return;
    const sources = await getBrokeredProjectBindings(projectId);
    const builtinNames = new Set(sources.filter(isBuiltinSource).map(({ name }) => name));
    const references = bindings.map(({ secretAlias }) => secretAlias);
    // Doppler-only registrations keep their existing authorization path.
    if (references.some((name) => builtinNames.has(name))) {
      return authorizeBuiltinSnapshot(projectId, referencedSnapshot(sources, references), {
        userId: await resolvePerson(),
      });
    }
  };
  const readBuiltin = createBuiltinSecretReader(eventStore, dopplerPersonId);
  // Grants are kept per Doppler binding (ADR 0031): the ids of the project's
  // current bindings, against which a grant's binding id is checked.
  const brokeredGrantBindingIds = async (projectId: string): Promise<ReadonlySet<string>> =>
    currentDopplerGrantBindingIds(await getBrokeredProjectBindings(projectId));
  /** The grant binding id of a call reading these references; undefined when one
   *  of them names no current binding, so nothing is auto-approved for it. */
  const brokeredGrantBindingIdFor = async (
    projectId: string,
    references: readonly string[],
  ): Promise<string | undefined> => {
    try {
      return brokeredDopplerBindingId(
        referencedSnapshot(await getBrokeredProjectBindings(projectId), references),
      );
    } catch {
      return undefined;
    }
  };
  const safeSocketPath =
    config.agentGatewayControlSocket === undefined
      ? undefined
      : secretHttpSocketPath(config.agentGatewayControlSocket);
  const secretAudit = createPostgresSecretAuditLog(db);
  const secretAccess = createSecretAccess(
    dopplerCredentialFor,
    dopplerPersonId,
    secretAudit,
    safeSocketPath,
    readBuiltin,
  );
  // Live placeholders of trusted CLI runs (ADR 0036), renewed and revoked by the Server.
  const placeholderLeases = createSecretPlaceholderLeases({ safe: secretAccess.placeholders });
  const secretDestinationPolicy = createSecretDestinationPolicy(eventStore);
  const runnerRoot =
    config.dataVolumeRoot === undefined ? undefined : join(config.dataVolumeRoot, 'runners');
  const trustedCliPlaceholders = createTrustedCliPlaceholders({
    destinations: secretDestinationPolicy,
    safe: secretAccess.placeholders,
    leases: placeholderLeases,
    // The supervisor a trusted CLI run is sent to (mcp-gateway-tools.ts).
    sandboxSupportsPlaceholders: async (projectId) => {
      if (runnerRoot === undefined) return false;
      const status = await requestRunnerSupervisor(join(runnerRoot, projectId, 'supervisor.sock'), {
        kind: 'status',
      });
      return status['secretPlaceholderVersion'] === 1;
    },
    // That supervisor runs in the project's original sandbox, which presents its own
    // person's client certificate to the egress gateway (ADR 0023 §4).
    peerFingerprint: async (projectId) => {
      const sandbox = await eventStore.projectSandboxes.projectDefault(projectId);
      if (sandbox === undefined) return undefined;
      return (await eventStore.getClaudeEgressClientCert(projectId, sandbox.userId))
        ?.fingerprint256;
    },
  });
  // Managed dev servers hold theirs while they run (ADR 0036).
  const devServerPlaceholders = createManagedDevServerPlaceholders({
    placeholders: createSecretPlaceholders({
      destinations: secretDestinationPolicy,
      safe: secretAccess.placeholders,
      leases: placeholderLeases,
    }),
    destinations: secretDestinationPolicy,
    store: eventStore,
    getProjectBindings: getBrokeredProjectBindings,
    // The sandbox the manager starts the server in for this person.
    peerFingerprint: async (projectId, userId) => {
      const sandbox = await resolveTurnSandbox(
        eventStore,
        projectId,
        userId === null ? undefined : { userId },
      );
      return (await eventStore.getClaudeEgressClientCert(projectId, sandbox.userId))
        ?.fingerprint256;
    },
  });
  const alertRoot = config.dataVolumeRoot || config.dataDir || config.workspacesDir;
  const safeStorage = createSafeStorageClient(safeSocketPath);
  // Read from the Safe for each card: the Server keeps no copy it could misreport.
  const protectionOf =
    safeSocketPath === undefined || safeStorage.protection === undefined
      ? undefined
      : async (projectId: string, secretId: string) =>
          (await safeStorage.protection!({ projectId, secretId })).protection;
  const signedApprovalHold = createSignedApprovalHold();
  const emergency =
    safeSocketPath === undefined ? undefined : createSafeEmergencyClient(safeSocketPath);
  const tripCanaries = emergency === undefined ? undefined : createTripCanaries(emergency);
  const devServerDeviceApproval =
    protectionOf === undefined
      ? undefined
      : createManagedDevServerDeviceApproval({
          store: eventStore,
          getProjectBindings: getBrokeredProjectBindings,
          protectionOf,
          destinations: secretDestinationPolicy,
          tripCanaries,
        });
  const safeSecrets: SafeSecretRouteDeps = {
    safe: safeStorage,
    ...(safeSocketPath === undefined || emergency === undefined
      ? {}
      : {
          emergency,
          approvalDevices: createSafeApprovalDeviceClient(safeSocketPath),
          ...(alertRoot
            ? {
                approvalDeviceAlertsStatePath: join(
                  alertRoot,
                  'server-state',
                  'safe-approval-device-alerts',
                ),
              }
            : {}),
        }),
    placeholderLeases,
    hasDefaultDoppler: async (projectId: string) =>
      dopplerBindingsOf(await getBrokeredProjectBindings(projectId)).some(
        (binding) => binding.isDefault,
      ),
    defaultDopplerNames: createDefaultDopplerNames({
      getProjectBindings: getBrokeredProjectBindings,
      credentialFor: dopplerCredentialFor,
      listNames: listSecretNames,
    }),
    audit: secretAudit,
  };
  const brokeredHttpTool = createBrokeredHttpTool({
    requireApprovalBinding: true,
    getProjectBindings: getBrokeredProjectBindings,
    secretAccess,
    consumeApproval: (input) => brokeredHttpConsumptions.consume(input),
    destinations: secretDestinationPolicy,
  });

  return {
    authorizeBuiltinSecrets,
    authorizeBuiltinSnapshot,
    brokeredHttpConsumptions,
    brokeredHttpGrants,
    getBrokeredProjectBindings,
    brokeredGrantBindingIds,
    brokeredGrantBindingIdFor,
    secretAccess,
    brokeredHttpTool,
    trustedCliPlaceholders,
    secretDestinationPolicy,
    /** The managed dev server manager's secret options, and the guard for its runtime. */
    managedDevServerSecrets: {
      /** What the approval shows and binds, with how each secret reaches the server. */
      providerSnapshot: async (
        projectId: string,
        bindings: readonly ManagedDevServerSecretBinding[],
      ) =>
        managedDevServerDeliverySnapshot(
          secretDestinationPolicy,
          await listProjectSecretSources(eventStore, projectId),
          bindings,
        ),
      resolveSecrets: createManagedDevServerSecretResolver({
        authorizeBuiltinSnapshot,
        getProjectBindings: getBrokeredProjectBindings,
        secretAccess,
        placeholders: devServerPlaceholders,
        destinations: secretDestinationPolicy,
        ...(devServerDeviceApproval === undefined
          ? {}
          : { deviceApproval: devServerDeviceApproval }),
      }),
      ...(devServerDeviceApproval === undefined ? {} : { deviceApproval: devServerDeviceApproval }),
      placeholderRestartDue: (instance: ManagedDevServerInstanceRecord, target: ProjectRecord) =>
        devServerPlaceholders.restartDue(instance, target),
      releaseSecrets: (instanceId: string) => devServerPlaceholders.release(instanceId),
    },
    guardManagedRuntime: (runtime: ManagedDevServerRuntime) => devServerPlaceholders.guard(runtime),
    /** What the control plane serves from these: standing grants and built-in secrets. */
    serverDeps: {
      listBrokeredGrants: async (projectId: string) =>
        brokeredHttpGrants.list(projectId, await brokeredGrantBindingIds(projectId)),
      revokeBrokeredGrant: (projectId: string, grantId: string) =>
        brokeredHttpGrants.revoke(projectId, grantId),
      safeSecrets,
      secretDestinationApprovals: createSecretDestinationApprovals({
        store: eventStore,
        getProjectBindings: getBrokeredProjectBindings,
        audit: secretAudit,
        ...(protectionOf === undefined ? {} : { protectionOf }),
        ...(tripCanaries === undefined ? {} : { tripCanaries }),
      }),
      ...(protectionOf === undefined
        ? {}
        : {
            signedSecretApprovals: {
              store: eventStore,
              getProjectBindings: getBrokeredProjectBindings,
              protectionOf,
              destinations: secretDestinationPolicy,
            },
          }),
      signedApprovalHold,
    },
  };
}

import type { Database, EventStore } from '@verity/store';
import type { Kysely } from 'kysely';
import type { createStoreDopplerCredentials, DopplerPerson } from './doppler-credential.js';
import { createSecretAccess } from './secret-access.js';
import { createPostgresSecretAuditLog } from './secret-audit-log.js';
import { createBrokeredHttpConsumptionStore } from './brokered-http-consumption.js';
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

export function createEmbeddedBrokeredHttp(
  db: Kysely<Database>,
  eventStore: Pick<EventStore, 'projectDopplerBindings'>,
  dopplerCredentialFor: ReturnType<typeof createStoreDopplerCredentials>,
  dopplerPersonId: (person: DopplerPerson) => Promise<string | null>,
  config: Pick<EmbeddedServerConfig, 'agentGatewayControlSocket'>,
) {
  const brokeredHttpConsumptions = createBrokeredHttpConsumptionStore(db);
  const brokeredHttpGrants = createBrokeredHttpGrantStore(db, {
    requireCurrentDopplerBinding: true,
  });
  /** The project's Doppler bindings (ADR 0031); empty when it has none. */
  const getBrokeredProjectBindings = async (
    projectId: string,
  ): Promise<readonly BrokeredHttpProjectBinding[]> =>
    (await eventStore.projectDopplerBindings.list(projectId)).map((binding) => ({
      id: binding.id,
      connectionId: binding.connectionId,
      ...(binding.tokenRevision === undefined ? {} : { tokenRevision: binding.tokenRevision }),
      dopplerProject: binding.dopplerProject,
      dopplerConfig: binding.dopplerConfig,
      isDefault: binding.isDefault,
    }));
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
  const secretAccess = createSecretAccess(
    dopplerCredentialFor,
    dopplerPersonId,
    createPostgresSecretAuditLog(db),
    config.agentGatewayControlSocket === undefined
      ? undefined
      : secretHttpSocketPath(config.agentGatewayControlSocket),
  );
  const brokeredHttpTool = createBrokeredHttpTool({
    requireApprovalBinding: true,
    getProjectBindings: getBrokeredProjectBindings,
    secretAccess,
    consumeApproval: (input) => brokeredHttpConsumptions.consume(input),
  });

  return {
    brokeredHttpConsumptions,
    brokeredHttpGrants,
    getBrokeredProjectBindings,
    brokeredGrantBindingIds,
    brokeredGrantBindingIdFor,
    secretAccess,
    brokeredHttpTool,
  };
}

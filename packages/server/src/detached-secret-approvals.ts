import type { FastifyInstance } from 'fastify';
import type { ServerDeps } from './server-deps.js';
import { registerSecretApprovalRoutes } from './secret-approval-routes.js';
import { legacyAdministratorId } from './view-state-routes.js';
import { secretApprovalNotice, type Conductor } from '@verity/session';
import type { EventStore } from '@verity/store';

import type {
  BrokeredToolApprovalRecord,
  BrokeredToolApprovalStore,
} from './brokered-tool-approval-store.js';
import type { McpGatewayDeps } from './mcp-gateway.js';
import { brokeredSecretReferences, referencedSnapshot } from './brokered-http-tool.js';
import { listProjectSecretSources } from './project-secret-sources.js';
import { createSecretDestinationPolicy } from './secret-destination-policy.js';
import {
  plaintextReferencesOf,
  secretRunDelivery,
  type SecretDeliveryEntry,
} from './secret-run-delivery.js';
import { trustedCliRequestSchema } from '@verity/secret-contracts';
import { mayApproveBuiltinSnapshot } from './permission-decision-authority.js';
import {
  brokeredSecretSource,
  snapshotHasPlaintext,
  tryParseBrokeredDopplerBinding,
} from './brokered-doppler-binding.js';

function currentSnapshotMatcher(gateway: Pick<McpGatewayDeps, 'authorizationSnapshot'>) {
  return async (record: BrokeredToolApprovalRecord): Promise<boolean> => {
    if (!tryParseBrokeredDopplerBinding(record.authorizationSnapshot)) return false;
    try {
      const current = await gateway.authorizationSnapshot?.({
        projectId: record.projectId,
        sessionId: record.sessionId,
        turnId: '',
        toolName: record.toolName,
        request: JSON.parse(record.canonicalInput) as Record<string, unknown>,
      });
      return current === record.authorizationSnapshot;
    } catch {
      return false;
    }
  };
}

type BindingStore = Pick<
  EventStore,
  'projectDopplerBindings' | 'safeSecrets' | 'secretDestinations'
>;

/** Compares a receipt with the project's stored bindings without contacting a
 * provider. Only a failed binding read is unknown; a request that no longer
 * resolves against the bindings is stale. */
async function storedSnapshotState(
  record: BrokeredToolApprovalRecord,
  bindings: () => ReturnType<typeof listProjectSecretSources>,
  store: Pick<EventStore, 'secretDestinations'>,
): Promise<
  { state: 'current'; delivery?: SecretDeliveryEntry[] } | { state: 'stale' | 'unknown' }
> {
  if (!tryParseBrokeredDopplerBinding(record.authorizationSnapshot)) return { state: 'stale' };
  let current;
  try {
    current = await bindings();
  } catch {
    return { state: 'unknown' };
  }
  let input: unknown;
  let references: readonly string[];
  try {
    input = JSON.parse(record.canonicalInput);
    references = brokeredSecretReferences(record.toolName, input);
  } catch {
    return { state: 'stale' };
  }
  // A receipt that names other plaintext than the stored destinations now call for,
  // including one from before plaintext approvals, can never run (ADR 0036).
  let delivery: SecretDeliveryEntry[] | undefined;
  if (record.toolName === 'verity_secret_run') {
    const request = trustedCliRequestSchema.safeParse(input);
    if (!request.success) return { state: 'stale' };
    try {
      const policy = createSecretDestinationPolicy(store);
      delivery = await secretRunDelivery(policy, current, request.data);
    } catch {
      return { state: 'unknown' };
    }
  }
  try {
    const snapshot = referencedSnapshot(current, references, plaintextReferencesOf(delivery ?? []));
    return JSON.stringify(snapshot) === record.authorizationSnapshot
      ? { state: 'current', ...(delivery && { delivery }) }
      : { state: 'stale' };
  } catch {
    return { state: 'stale' };
  }
}

function historySnapshotMatcher(store: BindingStore) {
  const byProject = new Map<string, ReturnType<typeof listProjectSecretSources>>();
  return async (record: BrokeredToolApprovalRecord): Promise<boolean> =>
    (
      await storedSnapshotState(
        record,
        () => {
          const bindings =
            byProject.get(record.projectId) ?? listProjectSecretSources(store, record.projectId);
          byProject.set(record.projectId, bindings);
          return bindings;
        },
        store,
      )
    ).state === 'current';
}

/** Restoring a card never restores a caller or executes a tool. Approval is a receipt
 * for an exact future invocation, checked again by the gateway at consumption. */
export function configureDetachedSecretApprovals(input: {
  conductor: Pick<Conductor, 'configureDetachedPermissions' | 'resumeDetachedPermission'>;
  store: Pick<EventStore, 'getSession'> &
    BindingStore &
    Parameters<typeof mayApproveBuiltinSnapshot>[0];
  approvals: BrokeredToolApprovalStore;
  gateway: Pick<McpGatewayDeps, 'authorizationSnapshot'>;
  localActor?: boolean;
  canExecute: (userId: string, projectId: string) => Promise<boolean>;
  /** What the Server adds to a live card's input, such as `secretDelivery` (ADR 0036). */
  presentation?: (
    projectId: string,
    toolName: string,
    request: unknown,
  ) => Promise<Record<string, unknown>>;
  /** Trips a trap secret a waiting card names, instead of showing it (ADR 0038). */
  tripCanary?: (projectId: string, toolName: string, request: unknown) => Promise<boolean>;
}): void {
  const { conductor, store, approvals, gateway } = input;
  const requestFor = (record: BrokeredToolApprovalRecord, historic = false) => {
    const binding = tryParseBrokeredDopplerBinding(record.authorizationSnapshot);
    if (!binding && !historic) return undefined;
    try {
      return {
        requestId: record.id,
        toolUseId: record.id,
        toolName: record.toolName,
        createdAt: Date.parse(record.createdAt),
        input: JSON.parse(record.canonicalInput) as Record<string, unknown>,
        ...(binding && {
          secretSource: brokeredSecretSource(binding),
          brokeredGrantBindingId: record.authorizationSnapshot,
        }),
      };
    } catch {
      return undefined;
    }
  };
  const matchesCurrentSnapshot = currentSnapshotMatcher(gateway);
  const actorFor = (actorId: string) =>
    input.localActor && actorId === '__local__' ? legacyAdministratorId : actorId;
  const mayApprove = async (record: BrokeredToolApprovalRecord, actorId: string) => {
    const snapshot = tryParseBrokeredDopplerBinding(record.authorizationSnapshot);
    return (
      snapshot !== undefined &&
      (await mayApproveBuiltinSnapshot(store, record.projectId, snapshot, actorFor(actorId)))
    );
  };
  conductor.configureDetachedPermissions({
    listUnrecordedDecisions: async (sessionId) =>
      (await approvals.listUnrecordedDecisions(sessionId)).flatMap((record) => {
        const request = requestFor(record, true);
        if (!request) return [];
        const outcome =
          record.status === 'denied'
            ? record.scope === null
              ? 'denied'
              : 'save_failed'
            : (record.scope ?? 'denied');
        return [secretApprovalNotice(request, outcome)];
      }),
    markScopedSaved: async (sessionId, id) => {
      await approvals.markScopedSaved(id, sessionId);
    },
    failScoped: async (sessionId, id) => {
      await approvals.failScoped(id, sessionId);
    },
    completeScoped: async (sessionId, id) => {
      const record = await approvals.get(id, sessionId);
      if (!record) throw new Error('The approved request no longer exists.');
      await approvals.consume(id, record);
    },
    resumeApproved: async (sessionId) => {
      for (const record of await approvals.listApproved(sessionId)) {
        const request = requestFor(record);
        if (
          !request ||
          !record.decidedBy ||
          !(await input.canExecute(actorFor(record.decidedBy), record.projectId)) ||
          !(await mayApprove(record, record.decidedBy))
        )
          continue;
        await conductor.resumeDetachedPermission(
          sessionId,
          request,
          actorFor(record.decidedBy),
          async () => {
            const active = (await approvals.listApproved(sessionId)).some(
              (entry) => entry.id === record.id,
            );
            const session = await store.getSession(sessionId);
            if (
              !active ||
              !session ||
              (session.projectId !== null && session.projectId !== record.projectId) ||
              !(await input.canExecute(actorFor(record.decidedBy!), record.projectId))
            )
              return false;
            return (await mayApprove(record, record.decidedBy!)) && matchesCurrentSnapshot(record);
          },
        );
      }
    },
    list: async (sessionId) => {
      if (!(await store.getSession(sessionId))) return [];
      const pending = await approvals.listPending(sessionId);
      const requests = [];
      for (const record of pending) {
        const request = requestFor(record);
        const bindings = () => listProjectSecretSources(store, record.projectId);
        // A card waiting since before its secret became a trap is not shown: the attempt
        // trips the trap now, as a new request would (ADR 0038).
        const trapped =
          request !== undefined &&
          (await input
            .tripCanary?.(record.projectId, record.toolName, request.input)
            .catch(() => false));
        if (request && trapped === true) {
          await approvals.retirePending(record.id, sessionId);
          continue;
        }
        if (request && (await matchesCurrentSnapshot(record))) {
          // One card that cannot be presented must not hide the others; the decision
          // route still checks its snapshot.
          const added = await input
            .presentation?.(record.projectId, record.toolName, request.input)
            .catch(() => ({}));
          const shown = added as { secretDelivery?: unknown } | undefined;
          if (
            snapshotHasPlaintext(record.authorizationSnapshot) &&
            shown?.secretDelivery === undefined
          ) {
            // Recover the warning from trusted storage when the presentation adapter
            // is unavailable. Use it only if the entire receipt still matches.
            const stored = await storedSnapshotState(record, bindings, store);
            if (stored.state === 'current' && stored.delivery !== undefined)
              requests.push({
                ...request,
                input: { ...request.input, secretDelivery: stored.delivery },
              });
            if (stored.state === 'stale') await approvals.retirePending(record.id, sessionId);
            continue;
          }
          requests.push({ ...request, input: { ...request.input, ...added } });
          continue;
        }
        // A receipt from before a binding change (or from before the upgrade to
        // binding snapshots) can never be approved, and stays pending without a card.
        // Retire it so the next identical request gets a fresh card; keep it while
        // the bindings cannot be read.
        if ((await storedSnapshotState(record, bindings, store)).state === 'stale')
          await approvals.retirePending(record.id, sessionId);
      }
      return requests;
    },
    decide: async (sessionId, id, decision, actorId, scope) => {
      const record = await approvals.get(id, sessionId);
      if (!record || record.status !== 'pending') return false;
      const session = await store.getSession(sessionId);
      if (
        !session ||
        (session.projectId !== null && session.projectId !== record.projectId) ||
        !(await input.canExecute(actorId, record.projectId))
      )
        return false;
      const request = requestFor(record);
      // Plaintext is allowed once or for this session, exactly as on a live card (ADR 0036);
      // never as a wider standing grant.
      const wider = scope !== undefined && scope !== 'once' && scope !== 'session';
      if (
        !request ||
        (wider && snapshotHasPlaintext(record.authorizationSnapshot)) ||
        (decision.behavior === 'allow' &&
          (!(await matchesCurrentSnapshot(record)) || !(await mayApprove(record, actorId))))
      )
        return false;
      // The durable continuation runs as the person who answered the card, and only
      // a turn of that person can redeem the receipt.
      return (
        (await approvals.decide(id, sessionId, decision.behavior === 'allow', actorId, scope)) !==
        undefined
      );
    },
  });
}

/** Install consent recovery and its history before admitting gateway calls. */
export function installDetachedSecretApprovals(
  app: FastifyInstance,
  deps: Pick<
    ServerDeps,
    | 'eventStore'
    | 'mcpGateway'
    | 'authRegistry'
    | 'secretDestinationApprovals'
    | 'signedApprovalHold'
  >,
  conductor: Conductor,
  canExecuteAs: (userId: string | null | undefined, projectId: string | null) => Promise<boolean>,
) {
  const gateway = deps.mcpGateway;
  if (!gateway) throw new Error('Secret approval wiring requires an MCP gateway.');
  if (gateway.detachedApprovals) {
    configureDetachedSecretApprovals({
      conductor,
      store: deps.eventStore,
      approvals: gateway.detachedApprovals,
      gateway,
      ...(deps.secretDestinationApprovals === undefined
        ? {}
        : {
            presentation: (projectId: string, toolName: string, request: unknown) =>
              deps.secretDestinationApprovals!.presentation(projectId, toolName, request),
            tripCanary: deps.secretDestinationApprovals.tripCanary,
          }),
      canExecute: (userId, projectId) =>
        canExecuteAs(
          userId === '__local__' && deps.authRegistry?.isEnabled() !== true ? undefined : userId,
          projectId,
        ),
      localActor: deps.authRegistry?.isEnabled() !== true,
    });
    registerSecretApprovalRoutes(app, {
      approvals: gateway.detachedApprovals,
      store: deps.eventStore,
      permitted: canExecuteAs,
      mayRequestSources: (userId, projectId, snapshot) =>
        mayApproveBuiltinSnapshot(
          deps.eventStore,
          projectId,
          snapshot,
          userId ?? legacyAdministratorId,
        ),
      refresh: (id) => conductor.refreshDetachedPermissions(id),
      isCurrent: currentSnapshotMatcher(gateway),
      historyMatcher: () => historySnapshotMatcher(deps.eventStore),
    });
  }
  return {
    ...gateway,
    authorizeDetachedApproval: async (input: {
      projectId: string;
      sessionId: string;
      turnId: string;
      decidedBy: string | null;
    }) => {
      const initiator = await deps.eventStore.runningTurnInitiator(input.sessionId, input.turnId);
      const local = deps.authRegistry?.isEnabled() !== true;
      const callerId = initiator?.userId ?? (local ? legacyAdministratorId : undefined);
      const approverId =
        local && input.decidedBy === '__local__' ? legacyAdministratorId : input.decidedBy;
      if (!callerId || callerId !== approverId)
        throw new Error('The secret approval belongs to a different user. Nothing ran.');
      await gateway.authorizeDetachedApproval?.(input);
    },
    surfaceDetachedApproval: (sessionId: string) => conductor.refreshDetachedPermissions(sessionId),
    ...(deps.signedApprovalHold === undefined
      ? {}
      : { takeDeviceApproval: deps.signedApprovalHold.take }),
    ...(deps.secretDestinationApprovals === undefined
      ? {}
      : { tripCanary: deps.secretDestinationApprovals.tripCanary }),
  };
}

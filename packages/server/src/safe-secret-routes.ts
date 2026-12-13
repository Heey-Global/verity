import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  deviceSignedApprovalSchema,
  positiveVersionSchema,
  safeHybridImportKeyRequestSchema,
  safeImportEnvelopeSchema,
  safeSecretNameSchema,
  safeSecretUsageSchema,
  secretContractIdSchema,
  type SafeImportBinding,
  type SafeKeyOwner,
  type SafeSecretUsage,
} from '@verity/secret-contracts';
import {
  DuplicateSafeSecretError,
  SafeOwnerKeyChangedError,
  SafeSecretChangedError,
  SafeSecretIdTakenError,
  SafeSecretManageRequiredError,
  SafeSecretOwnerNotMemberError,
  SafeSecretProjectGoneError,
  SafeSecretSharedError,
  type EventStore,
  type SafeSecretChangeRecorder,
  type SafeSecretRow,
} from '@verity/store';
import {
  SafeKeyringError,
  SafeApprovalRefusedError,
  SecretSafeOutdatedError,
  SecretSafeUnavailableError,
} from '@verity/vault';
import { z } from 'zod';

import type { BrokeredHttpProjectBinding } from './brokered-http-tool.js';
import { dopplerBindingsOf, type ProjectDopplerBinding } from './doppler-secret-reference.js';
import { DopplerSecretResolutionError } from './doppler-secret-resolver.js';
import type { SafeApprovalDeviceClient } from './safe-approval-device-routes.js';
import type { SafeEmergencyClient } from './safe-emergency-routes.js';
import type { SafeStorageClient } from './secret-access.js';
import { createPostgresSecretAuditLog, type SecretAuditLog } from './secret-audit-log.js';
import { viewerId } from './view-state-routes.js';
import { placeholderSecretKey, type SecretPlaceholderLeases } from './secret-placeholder-leases.js';
import { storedValueSha256 } from './signed-secret-approvals.js';
import {
  createPendingImports,
  importNeverCommitted,
  type PendingImport,
} from './safe-secret-pending-import.js';

const projectParams = z.object({ id: z.string().min(1).max(200) }).strict();
const secretParams = z
  .object({ id: z.string().min(1).max(200), secretId: secretContractIdSchema })
  .strict();
const createBody = z
  .object({
    /** Chosen by the app, which binds the value to it before the Server sees it. */
    id: secretContractIdSchema,
    name: safeSecretNameSchema,
    usage: safeSecretUsageSchema.default('code'),
    importKeyId: secretContractIdSchema,
    envelope: safeImportEnvelopeSchema,
  })
  .strict();
const replaceBody = z
  .object({
    /** The new version: the current one plus one, as the app bound the value to. */
    version: positiveVersionSchema,
    importKeyId: secretContractIdSchema,
    envelope: safeImportEnvelopeSchema,
    /** A protected secret's new value, signed on a registered device (ADR 0038). */
    approval: deviceSignedApprovalSchema.optional(),
  })
  .strict();
/** How often waiting imports of protected values are retried. */
const PENDING_IMPORT_SWEEP_MS = 60_000;
const deleteBody = z.object({ version: positiveVersionSchema }).strict();
const usageBody = deleteBody.extend({ usage: safeSecretUsageSchema });

export interface SafeSecretRouteDeps {
  safe: SafeStorageClient;
  emergency?: SafeEmergencyClient;
  approvalDevices?: SafeApprovalDeviceClient;
  approvalDeviceAlertsStatePath?: string;
  /**
   * The names in the project's default Doppler binding as this person can read them now:
   * empty without a default binding, undefined when they cannot be read.
   */
  defaultDopplerNames(projectId: string, userId: string): Promise<readonly string[] | undefined>;
  /** Whether bare names also reach a default Doppler config, readable only with a person's access. */
  hasDefaultDoppler?(projectId: string): Promise<boolean>;
  audit: Pick<SecretAuditLog, 'append'>;
  /** Live placeholders, renewed at once when a secret loses a destination (ADR 0036). */
  placeholderLeases?: Pick<SecretPlaceholderLeases, 'refresh'>;
}

export interface SafeSecretRouteContext extends SafeSecretRouteDeps {
  store: Pick<
    EventStore,
    | 'getProject'
    | 'safeSecrets'
    | 'safeDecoys'
    | 'secretDestinations'
    | 'hasProjectPermission'
    | 'isActiveAdministrator'
  >;
}

/**
 * The default Doppler binding's names as one person reads them, for the name check when
 * adding a secret. The names are theirs to see only through their own access (ADR 0023
 * §3). When that access is missing or Doppler refuses or fails, the result is undefined:
 * a name Doppler holds out of view is settled at use, where the built-in secret wins.
 */
export function createDefaultDopplerNames(options: {
  getProjectBindings(projectId: string): Promise<readonly BrokeredHttpProjectBinding[]>;
  credentialFor(
    userId: string,
    projectId: string,
    connectionId: string,
    scope: Pick<ProjectDopplerBinding, 'dopplerProject' | 'dopplerConfig'>,
  ): Promise<Uint8Array>;
  listNames(input: {
    dopplerProject: string;
    dopplerConfig: string;
    token: Uint8Array;
  }): Promise<string[]>;
}): SafeSecretRouteDeps['defaultDopplerNames'] {
  return async (projectId, userId) => {
    const binding = dopplerBindingsOf(await options.getProjectBindings(projectId)).find(
      (candidate) => candidate.isDefault,
    );
    if (binding === undefined) return [];
    const scope = { dopplerProject: binding.dopplerProject, dopplerConfig: binding.dopplerConfig };
    let token: Uint8Array;
    try {
      token = await options.credentialFor(userId, projectId, binding.connectionId, scope);
    } catch (error) {
      if (error instanceof DopplerSecretResolutionError) return undefined;
      throw error;
    }
    try {
      return await options.listNames({ ...scope, token });
    } catch (error) {
      // The lister reports a refused token and an unreachable Doppler alike.
      if (error instanceof DopplerSecretResolutionError) return undefined;
      throw error;
    } finally {
      token.fill(0);
    }
  };
}

/** What members see of a secret: never its ciphertext, its data key or its owner key. */
function view(secret: SafeSecretRow, viewer: string) {
  return {
    id: secret.id,
    name: secret.name,
    storage: 'builtin' as const,
    usage: secret.usage,
    // Whose key encrypts it; the app binds a replacement of its own "Only me" value to it.
    owner: secret.owner.kind,
    ownedByYou: secret.owner.kind === 'person' && secret.owner.personId === viewer,
    version: secret.version,
    // How agents address it (ADR 0035): the bare name.
    reference: secret.name,
    createdBy: secret.createdBy,
    createdAt: secret.createdAt.toISOString(),
    updatedBy: secret.updatedBy,
    updatedAt: secret.updatedAt.toISOString(),
  };
}

function refuse(reply: FastifyReply, status: number, code: string, error: string) {
  return reply.code(status).send({ error, code });
}

/** Safe failures as the app can explain them; anything else stays a server error. */
function safeFailure(
  reply: FastifyReply,
  error: unknown,
  operation: 'import' | 'reseal' = 'import',
) {
  if (error instanceof SecretSafeUnavailableError || error instanceof SecretSafeOutdatedError)
    return refuse(
      reply,
      503,
      'safe_unavailable',
      'The Secret Safe is not available. Ask the administrator to check the agent gateway.',
    );
  if (error instanceof SafeApprovalRefusedError) {
    return error.reason === 'damaged'
      ? refuse(
          reply,
          503,
          'safe_unavailable',
          'The Secret Safe needs its protection state restored. Ask the administrator to check the agent gateway.',
        )
      : refuse(
          reply,
          409,
          'safe_approval_refused',
          'The Secret Safe refused this operation. A new approval may be required.',
        );
  }
  if (error instanceof SafeKeyringError) {
    return operation === 'import'
      ? refuse(
          reply,
          409,
          'safe_import_refused',
          'The Secret Safe did not accept the value. Enter it again to encrypt it for the current Safe key.',
        )
      : refuse(
          reply,
          409,
          'safe_reseal_refused',
          'The Secret Safe could not apply the new usage rule.',
        );
  }
  throw error;
}

type SecretChangeAction =
  | { action: 'created' | 'replaced' | 'deleted' }
  | { action: 'shared' | 'unshared'; sharedProjectId: string }
  | { action: 'rule_changed'; previousUsage: SafeSecretUsage; usage: SafeSecretUsage };

/** The same audit record applies to a direct change and to deletion during member removal. */
export function recordSafeSecretChange(
  audit: SafeSecretRouteDeps['audit'] | undefined,
  userId: string,
  action: SecretChangeAction,
): SafeSecretChangeRecorder {
  const actorHash = createHash('sha256').update(userId).digest('hex');
  return async (tx, secret) => {
    await (audit ?? createPostgresSecretAuditLog(tx)).append(
      {
        projectId: secret.projectId,
        kind: 'secret_changed',
        aliases: [],
        providerBindings: [],
        change: { secretId: secret.id, name: secret.name, version: secret.version, ...action },
        actorHash,
        recordedAt: new Date().toISOString(),
      },
      tx,
    );
  };
}

function keyOwner(usage: SafeSecretUsage, projectId: string, userId: string): SafeKeyOwner {
  return usage === 'owner' ? { kind: 'person', personId: userId } : { kind: 'project', projectId };
}

function ownerNotMember(reply: FastifyReply, error: SafeSecretOwnerNotMemberError) {
  return refuse(reply, 403, 'secret_owner_not_member', error.message);
}

/**
 * Built-in secrets of a project (ADR 0035): stored in the Safe, managed next to the
 * project's Doppler bindings. Members with Code see the list; members with Manage add,
 * replace and delete (paired-route-policy.ts). Values arrive encrypted for the Safe's
 * import key and leave only as ciphertext under the owner's data key, which the
 * Server cannot open. Every change is recorded in the project's secret audit chain in
 * the same transaction.
 */
export function installSafeSecrets(app: FastifyInstance, ctx: SafeSecretRouteContext) {
  const recorder = (userId: string, action: SecretChangeAction) =>
    recordSafeSecretChange(ctx.audit, userId, action);

  const pendingImports = createPendingImports({
    store: ctx.store,
    safe: ctx.safe,
    record: (userId) => recorder(userId, { action: 'replaced' }),
  });
  type SecretHandler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  const tails = new Map<string, Promise<void>>();
  /** Runs `step` after every earlier step on the same secret, one at a time. */
  const lockedSecret = async <T>(
    projectId: string,
    secretId: string,
    step: () => Promise<T>,
  ): Promise<T> => {
    const key = JSON.stringify([projectId, secretId]);
    const predecessor = tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = predecessor.then(() => pending);
    tails.set(key, tail);
    await predecessor;
    try {
      return await step();
    } finally {
      release();
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
  const withSecretLock =
    (handler: SecretHandler): SecretHandler =>
    async (request, reply) => {
      const params = secretParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: 'invalid secret' });
      const { id, secretId } = params.data;
      return lockedSecret(id, secretId, async () => {
        // Before anything reads the secret's version: finish what an earlier change left.
        const resumed = await pendingImports.resume(id, secretId).then(
          () => true,
          () => false,
        );
        // A change while it waits could make the Safe's only accepted copy look stale.
        if (
          !resumed &&
          request.method !== 'GET' &&
          (await ctx.store.safeSecrets.pendingImport(id, secretId)) !== undefined
        )
          return refuse(
            reply,
            409,
            'secret_change_pending',
            'An earlier change to this secret is still being finished. Try again shortly.',
          );
        return handler(request, reply);
      });
    };
  // After a restart, a protected value the Safe committed but the Server did not store;
  // each under its secret's lock, like a request.
  const sweep = () =>
    void pendingImports.sweep((projectId, secretId, step) =>
      lockedSecret(projectId, secretId, step),
    );
  sweep();
  // Agents' uses of the secret fail meanwhile, so it is not left to the next settings visit.
  const sweeping = setInterval(sweep, PENDING_IMPORT_SWEEP_MS);
  sweeping.unref();
  app.addHook('onClose', (_instance, done) => {
    clearInterval(sweeping);
    done();
  });

  const protection: SecretHandler = async (request, reply) => {
    const params = secretParams.parse(request.params);
    const projectId = params.id;
    const secretId = params.secretId;
    const userId = viewerId(request);
    if (
      !(await ctx.store.isActiveAdministrator(userId)) &&
      !(await ctx.store.hasProjectPermission(userId, projectId, 'manage'))
    ) {
      return refuse(reply, 403, 'secret_manage_required', 'Project Manage permission is required.');
    }
    const current = await ctx.store.safeSecrets.get(projectId, secretId);
    if (current === undefined) return reply.code(404).send({ error: 'secret not found' });
    if (current.owner.kind === 'person' && current.owner.personId !== userId)
      return refuse(
        reply,
        403,
        'secret_owner_only',
        'Only the owner can manage this secret’s protection.',
      );
    if (ctx.safe.protection === undefined)
      return safeFailure(reply, new SecretSafeUnavailableError());

    const { keyId, nonce, ciphertext, version } = current;
    const valueSha256 = storedValueSha256(current);
    const approval =
      request.method === 'PUT'
        ? z.object({ approval: deviceSignedApprovalSchema }).strict().safeParse(request.body)
        : undefined;
    if (approval?.success === false)
      return reply.code(400).send({ error: 'invalid protection approval' });
    const signed = approval?.data.approval;
    const statement = signed?.statement;
    if (
      statement !== undefined &&
      (statement.kind !== 'protection' ||
        statement.projectId !== projectId ||
        statement.secretId !== secretId ||
        statement.current.version !== version ||
        statement.current.valueSha256 !== valueSha256)
    )
      return refuse(
        reply,
        409,
        'secret_changed',
        'Open the secret again before changing its protection.',
      );

    // Verity sets up the only canary of a project itself (ADR 0038).
    if (statement?.kind === 'protection' && statement.protection === 'canary') {
      return refuse(
        reply,
        409,
        'safe_protection_activation_unavailable',
        'Marking a secret as a canary is not available.',
      );
    }
    // The trap is turned off as a whole, so it is not left behind as an ordinary secret.
    if (signed !== undefined && (await ctx.store.safeDecoys.get(projectId))?.secretId === secretId)
      return refuse(reply, 409, 'secret_is_trap', 'Turn the trap off to remove this secret.');

    const ownerKey =
      signed === undefined ? undefined : await ctx.store.safeSecrets.ownerKeyById(keyId);
    if (signed !== undefined && ownerKey === undefined)
      return refuse(
        reply,
        409,
        'secret_changed',
        'Open the secret again before changing its protection.',
      );
    try {
      const state = await ctx.safe.protection({
        projectId,
        secretId,
        ...(signed === undefined || ownerKey === undefined
          ? {}
          : {
              approval: signed,
              current: {
                storage: 'builtin',
                secret: {
                  projectId,
                  id: secretId,
                  name: current.name,
                  owner: current.owner,
                  version,
                  keyId,
                  nonce,
                  ciphertext,
                },
                ownerKey,
              },
            }),
      });
      if (statement?.kind === 'protection' && state.protection !== statement.protection) {
        return refuse(
          reply,
          409,
          'safe_approval_refused',
          'The Safe did not apply this protection change.',
        );
      }
      if (
        state.protection !== 'none' &&
        (state.version !== version || state.valueSha256 !== valueSha256)
      ) {
        return refuse(
          reply,
          409,
          'secret_changed',
          'The Safe protection state does not match the stored value.',
        );
      }
      reply.header('cache-control', 'no-store');
      return {
        protection: state.protection,
        revision: state.revision,
        current: { version, valueSha256 },
      };
    } catch (error) {
      return safeFailure(reply, error);
    }
  };

  app.get('/projects/:id/safe-secrets/:secretId/protection', withSecretLock(protection));
  app.put('/projects/:id/safe-secrets/:secretId/protection', withSecretLock(protection));

  app.get('/projects/:id/safe-secrets', async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid project id' });
    if ((await ctx.store.getProject(params.data.id)) === undefined)
      return reply.code(404).send({ error: 'project not found' });
    const projectId = params.data.id;
    const available = await ctx.store.safeSecrets.listAvailable(projectId);
    const shares = await ctx.store.safeSecrets.sharesOf(
      available.filter((secret) => secret.projectId === projectId).map(({ id }) => id),
    );
    const viewer = viewerId(request);
    // Someone else's "Only me" secret is listed only to those who manage this project:
    // they may delete it, or, when another project shares it, remove it from this one.
    const manages =
      (await ctx.store.isActiveAdministrator(viewer)) ||
      (await ctx.store.hasProjectPermission(viewer, projectId, 'manage'));
    const visible = available.filter(
      (secret) => manages || secret.owner.kind !== 'person' || secret.owner.personId === viewer,
    );
    // Destinations (ADR 0036) are managed where the secret lives and apply wherever it is used.
    const destinations = await ctx.store.secretDestinations.ofBuiltin(visible.map(({ id }) => id));
    // The trap Verity set up (ADR 0038) is marked only for those who manage the project,
    // who also turn it off; everyone else sees it like any other secret.
    const decoy = manages ? (await ctx.store.safeDecoys.get(projectId))?.secretId : undefined;
    // Shared secrets are listed where they are used, but managed in their own project.
    return {
      // The app binds "Only me" values to the person saving them.
      viewerId: viewer,
      secrets: visible.map((secret) =>
        secret.projectId === projectId
          ? {
              ...view(secret, viewer),
              destinations: destinations.get(secret.id) ?? [],
              sharedWith: shares.get(secret.id) ?? [],
              ...(secret.id === decoy ? { decoy: true } : {}),
            }
          : {
              ...view(secret, viewer),
              destinations: destinations.get(secret.id) ?? [],
              sharedFrom: secret.projectId,
            },
      ),
    };
  });

  app.get('/projects/:id/safe-secrets/import-key', async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid project id' });
    if ((await ctx.store.getProject(params.data.id)) === undefined)
      return reply.code(404).send({ error: 'project not found' });
    try {
      // Only the key: the app computes the fingerprint it pins itself.
      return await ctx.safe.importKey();
    } catch (error) {
      return safeFailure(reply, error);
    }
  });

  // The hybrid key of ADR 0037. A Safe without it answers 404 like an older Server, so
  // an app that has not moved its pin yet keeps using the X25519 key.
  app.post('/projects/:id/safe-secrets/import-key/hybrid', async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    const input = safeHybridImportKeyRequestSchema.safeParse(request.body);
    if (!params.success || !input.success)
      return reply.code(400).send({ error: 'invalid challenge' });
    if ((await ctx.store.getProject(params.data.id)) === undefined)
      return reply.code(404).send({ error: 'project not found' });
    try {
      // The proof is for the app; the Server cannot check or forge it.
      return await ctx.safe.hybridImportKey(input.data.challenge);
    } catch (error) {
      if (error instanceof SecretSafeOutdatedError)
        return refuse(
          reply,
          404,
          'safe_hybrid_key_unavailable',
          'The Secret Safe does not offer a post-quantum import key yet.',
        );
      if (error instanceof SafeKeyringError)
        return reply.code(400).send({ error: 'invalid challenge' });
      return safeFailure(reply, error);
    }
  });

  app.post('/projects/:id/safe-secrets', async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    const input = createBody.safeParse(request.body);
    if (!params.success || !input.success) return reply.code(400).send({ error: 'invalid secret' });
    const projectId = params.data.id;
    const userId = viewerId(request);
    const { id, name, usage, importKeyId, envelope } = input.data;
    if ((await ctx.store.getProject(projectId)) === undefined)
      return reply.code(404).send({ error: 'project not found' });
    const nameTaken = () =>
      refuse(
        reply,
        409,
        'secret_name_taken',
        `A secret named ${name} already exists in this project.`,
      );
    if ((await ctx.store.safeSecrets.getByName(projectId, name)) !== undefined) return nameTaken();
    // Names the person cannot see in the default binding are not checked; the built-in
    // secret then wins for the bare name, as when Doppler gains it later.
    const dopplerNames = await ctx.defaultDopplerNames(projectId, userId);
    if (dopplerNames?.includes(name) === true)
      return refuse(
        reply,
        409,
        'secret_name_in_doppler',
        `The project's default Doppler config already has ${name}. Choose another name.`,
      );
    const owner = keyOwner(usage, projectId, userId);
    const binding: SafeImportBinding = {
      projectId,
      secretId: id,
      name,
      owner,
      version: 1,
      importKeyId,
    };
    // A concurrent first secret of the project may store its data key first; the value
    // is then imported again under that key, which the envelope allows.
    for (let attempt = 0; ; attempt += 1) {
      const ownerKey = await ctx.store.safeSecrets.ownerKey(owner);
      let imported;
      try {
        imported = await ctx.safe.importValue({ binding, envelope, ownerKey });
      } catch (error) {
        return safeFailure(reply, error);
      }
      try {
        const created = await ctx.store.safeSecrets.create({
          id,
          projectId,
          name,
          usage,
          owner,
          createdBy: userId,
          checkManage: true,
          ownerKey: imported.ownerKey,
          sealed: imported.sealed,
          record: recorder(userId, { action: 'created' }),
        });
        reply.code(201);
        return view(created, userId);
      } catch (error) {
        if (error instanceof SafeOwnerKeyChangedError) {
          if (attempt === 0) continue;
          return refuse(reply, 409, 'secret_changed', 'Save the secret again.');
        }
        if (error instanceof DuplicateSafeSecretError) return nameTaken();
        // The app chose the ID and bound the value to it; it encrypts again under a new one.
        if (error instanceof SafeSecretIdTakenError)
          return refuse(reply, 409, 'secret_id_taken', 'Save the secret again.');
        if (error instanceof SafeSecretProjectGoneError)
          return reply.code(404).send({ error: 'project not found' });
        if (error instanceof SafeSecretOwnerNotMemberError) return ownerNotMember(reply, error);
        if (error instanceof SafeSecretManageRequiredError)
          return refuse(reply, 403, 'secret_manage_required', error.message);
        throw error;
      }
    }
  });

  const replaceSecretValue: SecretHandler = async (request, reply) => {
    const params = secretParams.safeParse(request.params);
    const input = replaceBody.safeParse(request.body);
    if (!params.success || !input.success)
      return reply.code(400).send({ error: 'invalid secret value' });
    const projectId = params.data.id;
    const userId = viewerId(request);
    const changed = () =>
      refuse(
        reply,
        409,
        'secret_changed',
        'The secret changed since it was opened. Open it again before saving.',
      );
    const current = await ctx.store.safeSecrets.get(projectId, params.data.secretId);
    if (current === undefined) return reply.code(404).send({ error: 'secret not found' });
    // An "Only me" secret is its owner's to replace (ADR 0035); others may delete it.
    if (current.owner.kind === 'person' && current.owner.personId !== userId)
      return refuse(
        reply,
        403,
        'secret_owner_only',
        'Only the person who chose "Only me" can replace this secret.',
      );
    if (input.data.version !== current.version + 1) return changed();
    const ownerKey = await ctx.store.safeSecrets.ownerKey(current.owner);
    // A stored secret's key owner always has a key; without one nothing can be replaced.
    if (ownerKey === undefined) return changed();
    const { version, importKeyId, envelope, approval } = input.data;
    // Checked before it takes the one pending slot; the Safe checks the rest.
    if (
      approval !== undefined &&
      (approval.statement.kind !== 'value' ||
        approval.statement.projectId !== projectId ||
        approval.statement.secretId !== current.id ||
        approval.statement.version !== version)
    )
      return refuse(
        reply,
        400,
        'invalid_value_approval',
        'The approval does not name this new value. Nothing was changed.',
      );
    // Kept before the Safe commits a signed value, so a failure below can be resumed.
    if (
      approval !== undefined &&
      !(await ctx.store.safeSecrets.setPendingImport(projectId, current.id, current.version, {
        version,
        name: current.name,
        owner: current.owner,
        importKeyId,
        envelope,
        approval,
        updatedBy: userId,
      } satisfies PendingImport))
    )
      // Another value may wait to be stored; it is the only copy the Safe will accept.
      return (await ctx.store.safeSecrets.pendingImport(projectId, current.id)) === undefined
        ? changed()
        : refuse(
            reply,
            409,
            'secret_change_pending',
            'An earlier change to this secret is still being finished. Try again shortly.',
          );
    let imported;
    try {
      imported = await ctx.safe.importValue({
        binding: {
          projectId,
          secretId: current.id,
          name: current.name,
          owner: current.owner,
          version,
          importKeyId,
        },
        envelope,
        ownerKey,
        ...(approval === undefined ? {} : { approval }),
      });
    } catch (error) {
      if (approval !== undefined) {
        // Refused, the Safe committed nothing; unreachable, it may have: resume decides.
        if (importNeverCommitted(error, true))
          await ctx.store.safeSecrets.clearPendingImport(projectId, current.id, current.version);
        else await pendingImports.resume(projectId, current.id).catch(() => undefined);
        const stored = await ctx.store.safeSecrets.get(projectId, current.id);
        if (stored?.version === version) return view(stored, userId);
        // Still kept: the Safe may have taken it, and the Server finishes it later.
        if ((await ctx.store.safeSecrets.pendingImport(projectId, current.id)) !== undefined)
          return refuse(
            reply,
            409,
            'secret_change_pending',
            'Your new value is still being stored. Open the secret again in a moment.',
          );
      }
      if (
        approval === undefined &&
        error instanceof SafeApprovalRefusedError &&
        error.reason === 'approval-required'
      )
        return refuse(
          reply,
          409,
          'secret_value_approval_required',
          'This secret is protected. Confirm the new value with Face ID in the Verity app.',
        );
      return safeFailure(reply, error);
    }
    try {
      return view(
        await ctx.store.safeSecrets.replace({
          projectId,
          id: current.id,
          expectedVersion: current.version,
          updatedBy: userId,
          checkManage: true,
          sealed: imported.sealed,
          record: recorder(userId, { action: 'replaced' }),
        }),
        userId,
      );
    } catch (error) {
      if (error instanceof SafeSecretChangedError || error instanceof SafeOwnerKeyChangedError)
        return changed();
      if (error instanceof SafeSecretProjectGoneError)
        return reply.code(404).send({ error: 'project not found' });
      if (error instanceof SafeSecretManageRequiredError)
        return refuse(reply, 403, 'secret_manage_required', error.message);
      throw error;
    }
  };
  app.put('/projects/:id/safe-secrets/:secretId/value', withSecretLock(replaceSecretValue));

  const changeSecretUsage: SecretHandler = async (request, reply) => {
    const params = secretParams.safeParse(request.params);
    const input = usageBody.safeParse(request.body);
    if (!params.success || !input.success)
      return reply.code(400).send({ error: 'invalid usage rule' });
    const projectId = params.data.id;
    const userId = viewerId(request);
    const { version, usage } = input.data;
    const changed = () =>
      refuse(
        reply,
        409,
        'secret_changed',
        'The secret changed since it was opened. Open it again before saving.',
      );
    const current = await ctx.store.safeSecrets.get(projectId, params.data.secretId);
    if (current === undefined) return reply.code(404).send({ error: 'secret not found' });
    if (current.owner.kind === 'person' && current.owner.personId !== userId)
      return refuse(
        reply,
        403,
        'secret_owner_only',
        'Only the person who chose "Only me" can change this usage rule.',
      );
    if (current.version !== version) return changed();
    if (current.usage === usage) return view(current, userId);
    const owner = keyOwner(usage, projectId, userId);
    const ownerKey = await ctx.store.safeSecrets.ownerKeyById(current.keyId);
    if (ownerKey === undefined) return changed();
    const secret = {
      projectId,
      id: current.id,
      name: current.name,
      owner: current.owner,
      version,
      keyId: current.keyId,
      nonce: current.nonce,
      ciphertext: current.ciphertext,
    };
    // The version is authenticated alongside the owner, so even a rule change that
    // keeps the project owner needs a new ciphertext. Retry a competing first key.
    for (let attempt = 0; ; attempt += 1) {
      const nextOwnerKey = await ctx.store.safeSecrets.ownerKey(owner);
      let resealed;
      try {
        resealed = await ctx.safe.reseal({ secret, ownerKey, nextOwner: owner, nextOwnerKey });
      } catch (error) {
        return safeFailure(reply, error, 'reseal');
      }
      try {
        return view(
          await ctx.store.safeSecrets.changeUsage({
            projectId,
            id: current.id,
            expectedVersion: version,
            updatedBy: userId,
            usage,
            owner,
            ownerKey: resealed.ownerKey,
            sealed: resealed.sealed,
            record: recorder(userId, {
              action: 'rule_changed',
              previousUsage: current.usage,
              usage,
            }),
          }),
          userId,
        );
      } catch (error) {
        if (error instanceof SafeOwnerKeyChangedError) {
          if (attempt === 0) continue;
          return changed();
        }
        if (error instanceof SafeSecretChangedError) return changed();
        if (error instanceof SafeSecretSharedError)
          return refuse(reply, 409, 'secret_shared', error.message);
        if (error instanceof SafeSecretProjectGoneError)
          return reply.code(404).send({ error: 'project not found' });
        if (error instanceof SafeSecretManageRequiredError)
          return refuse(reply, 403, 'secret_manage_required', error.message);
        if (error instanceof SafeSecretOwnerNotMemberError) return ownerNotMember(reply, error);
        throw error;
      }
    }
  };
  app.put('/projects/:id/safe-secrets/:secretId/usage', withSecretLock(changeSecretUsage));

  const deleteSecret: SecretHandler = async (request, reply) => {
    const params = secretParams.safeParse(request.params);
    const input = deleteBody.safeParse(request.body);
    if (!params.success || !input.success) return reply.code(400).send({ error: 'invalid secret' });
    const projectId = params.data.id;
    const userId = viewerId(request);
    if ((await ctx.store.safeSecrets.get(projectId, params.data.secretId)) === undefined)
      return reply.code(404).send({ error: 'secret not found' });
    // A trap goes only with its canary, signed off on a device (ADR 0038).
    if ((await ctx.store.safeDecoys.get(projectId))?.secretId === params.data.secretId)
      return refuse(reply, 409, 'secret_is_trap', 'Turn the trap off to remove this secret.');
    try {
      await ctx.store.safeSecrets.delete({
        projectId,
        id: params.data.secretId,
        expectedVersion: input.data.version,
        managedBy: userId,
        record: recorder(userId, { action: 'deleted' }),
      });
    } catch (error) {
      if (error instanceof SafeSecretChangedError)
        return refuse(
          reply,
          409,
          'secret_changed',
          'The secret changed since it was opened. Open it again before deleting it.',
        );
      if (error instanceof SafeSecretProjectGoneError)
        return reply.code(404).send({ error: 'project not found' });
      if (error instanceof SafeSecretManageRequiredError)
        return refuse(reply, 403, 'secret_manage_required', error.message);
      throw error;
    }
    // A deleted secret has no destination left, so its live placeholders are revoked now
    // rather than at their next renewal (ADR 0036). It never fails the deletion.
    await ctx.placeholderLeases
      ?.refresh(placeholderSecretKey({ kind: 'builtin', secretId: params.data.secretId }))
      .catch(() => undefined);
    return reply.code(204).send();
  };
  app.delete('/projects/:id/safe-secrets/:secretId', withSecretLock(deleteSecret));
}

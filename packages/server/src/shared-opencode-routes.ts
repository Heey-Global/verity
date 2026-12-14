import type { FastifyInstance } from 'fastify';
import {
  SealedError,
  SharedOpenCodeConflict,
  type ProviderConnectionKind,
  type SharedOpenCodeCredentialUpdate,
} from '@verity/store';
import { z } from 'zod';
import './fastify-augmentation.js';
import type { SharedOpenCodeAuditEvent } from './audit-recorder.js';
import type { ServerContext } from './server-context.js';
import { legacyAdministratorId, viewerId } from './view-state-routes.js';

type Persist = (
  userId: string,
  provider: ProviderConnectionKind,
  write: () => Promise<void>,
  connectionId?: string | null,
) => Promise<void>;

const saveBody = z
  .object({
    baseUrl: z.string().trim().url().max(2048),
    /** Absent keeps the stored key. */
    apiKey: z.string().trim().min(1).max(4096).optional(),
    label: z.string().trim().min(1).max(60).nullable().optional(),
  })
  .strict();
const modelsBody = z
  .object({ disabled: z.array(z.string().trim().min(1).max(512)).max(5000) })
  .strict();
const allMembersBody = z.object({ allMembers: z.boolean() }).strict();
const grantParams = z.object({ userId: z.string().min(1).max(200) }).strict();
const grantBody = z.object({ granted: z.boolean() }).strict();
const usageQuery = z.object({ days: z.enum(['7', '30']).default('7') }).strict();

const DAY_MS = 24 * 60 * 60 * 1000;

/** Scheme, host and port: where a key is sent. */
const origin = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

/**
 * The shared OpenCode access (ADR 0023 §3b): one upstream key the administrator
 * provides to selected people or every member, and its use per person. Unlisted
 * in the paired route policy, so only an active administrator reaches these
 * routes; each handler checks it again. The key is never returned.
 *
 * Every change runs through the personal-credential queue, whose change
 * notification projects the gateway's personal section and rewrites the
 * people's OpenCode files: a revoked person loses the access on that
 * projection, and a running turn of theirs gets nothing from then on.
 */
export function installSharedOpenCode(
  app: FastifyInstance,
  ctx: Pick<ServerContext, 'deps'>,
  services: {
    persist: Persist;
    /** Lists the provider's models with the given address and key, proving both work. */
    listOpenCodeModels: (baseUrl: string, apiKey: string) => Promise<string[]>;
  },
): void {
  const { deps } = ctx;
  const store = deps.eventStore;
  const shared = () => store.sharedOpenCode;
  const unsealed = () => {
    if (deps.secretCipher?.isSealed() === true) throw new SealedError();
  };
  const administrator = (userId: string) => store.isActiveAdministrator(userId);
  const audit = (userId: string, event: SharedOpenCodeAuditEvent) =>
    deps.audit?.recorder.sharedOpenCode({
      ...event,
      initiator: { kind: 'user', userId },
    }) ?? Promise.resolve();
  /** Runs a change in the administrator's queue, then reprojects everyone's OpenCode. */
  const change = (userId: string, write: () => Promise<void>) =>
    services.persist(userId, 'opencode', write, null);

  const changePermissions = async (userId: string, write: () => Promise<boolean>) => {
    let changed = false;
    try {
      await change(userId, async () => {
        changed = await write();
      });
      return changed;
    } catch (error) {
      if (!(error instanceof SharedOpenCodeConflict)) throw error;
      return undefined;
    }
  };

  // A finished turn's tokens go to the shared turn it opened, if it did.
  const unsubscribe = deps.bus.subscribeAll((sessionId, { event }, turnId) => {
    if (event.t !== 'result' || turnId === undefined) return;
    void shared()
      .finishTurn(turnId, sessionId, event.usage)
      .catch((error: unknown) => {
        if (error instanceof SealedError) return;
        console.warn(`verity: shared OpenCode tokens not recorded: ${String(error)}`);
      });
  });
  app.addHook('onClose', (_instance, done) => {
    unsubscribe();
    done();
  });

  app.get('/shared-opencode', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const userId = viewerId(request);
    if (!(await administrator(userId))) return reply.code(403).send({ error: 'forbidden' });
    const [access, people] = await Promise.all([
      shared().status(),
      store.userProfiles.listActive(),
    ]);
    return {
      access:
        access === undefined
          ? null
          : {
              id: access.id,
              label: access.label,
              baseUrl: access.baseUrl,
              models: (access.models ?? '').split('\n').filter(Boolean),
              catalogModels: (access.catalogModels ?? '').split('\n').filter(Boolean),
              disabledModels: (access.disabledModels ?? '').split('\n').filter(Boolean),
              allMembers: access.allMembers,
              grantees: access.grantees,
              updatedAt: access.updatedAt.toISOString(),
            },
      people: people.map((person) => ({
        id: person.userId,
        name: person.displayName,
        isViewer: person.userId === userId,
        instanceOwner: person.userId === legacyAdministratorId,
      })),
    };
  });

  app.put('/shared-opencode', async (request, reply) => {
    const userId = viewerId(request);
    reply.header('cache-control', 'no-store');
    if (!(await administrator(userId))) return reply.code(403).send({ error: 'forbidden' });
    unsealed();
    const input = saveBody.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid OpenCode access' });
    // The stored key only ever goes to the host it was given for: a new
    // address needs its key again, or an address change could send it anywhere.
    let credentials: SharedOpenCodeCredentialUpdate;
    let apiKey: string;
    if (input.data.apiKey === undefined) {
      const stored = await shared().credential();
      if (stored === undefined || origin(stored.baseUrl) !== origin(input.data.baseUrl))
        return reply.code(400).send({ error: 'enter the API key for this address' });
      credentials = { expectedCredential: stored };
      apiKey = stored.apiKey;
    } else {
      credentials = { credential: input.data.apiKey };
      apiKey = input.data.apiKey;
    }
    let models: string[];
    try {
      models = await services.listOpenCodeModels(input.data.baseUrl, apiKey);
    } catch {
      return reply
        .code(400)
        .send({ error: 'this address and key did not answer with a model list' });
    }
    let saved: { id: string } | undefined;
    try {
      await change(userId, async () => {
        saved = await shared().save(userId, {
          baseUrl: input.data.baseUrl,
          ...credentials,
          ...(input.data.label === undefined ? {} : { label: input.data.label }),
          models: models.join('\n'),
        });
      });
    } catch (error) {
      if (!(error instanceof SharedOpenCodeConflict)) throw error;
      return reply.code(409).send({ error: error.message });
    }
    if (saved === undefined) throw new Error('the shared OpenCode access was not saved');
    await audit(userId, { action: 'saved', accessId: saved.id });
    return { id: saved.id, baseUrl: input.data.baseUrl, models };
  });

  app.delete('/shared-opencode', async (request, reply) => {
    const userId = viewerId(request);
    if (!(await administrator(userId))) return reply.code(403).send({ error: 'forbidden' });
    let removed: string | undefined;
    await change(userId, async () => {
      removed = await shared().remove();
    });
    if (removed === undefined) return reply.code(404).send({ error: 'no shared access' });
    await audit(userId, { action: 'removed', accessId: removed });
    return reply.code(204).send();
  });

  // Which of the provider's models members may use. Models it lists later stay on.
  app.put('/shared-opencode/models', async (request, reply) => {
    const userId = viewerId(request);
    if (!(await administrator(userId))) return reply.code(403).send({ error: 'forbidden' });
    const body = modelsBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid model choice' });
    const access = await shared().status();
    if (access === undefined) return reply.code(404).send({ error: 'no shared access' });
    const changed = await changePermissions(userId, () =>
      shared().setDisabledModels(access.id, body.data.disabled),
    );
    if (changed === undefined)
      return reply
        .code(409)
        .send({ error: 'the shared OpenCode access changed; reload and retry' });
    // Removed between reading it and writing the choice.
    if (!changed) return reply.code(404).send({ error: 'no shared access' });
    return reply.code(204).send();
  });

  app.put('/shared-opencode/all-members', async (request, reply) => {
    const userId = viewerId(request);
    if (!(await administrator(userId))) return reply.code(403).send({ error: 'forbidden' });
    const body = allMembersBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid change' });
    const { allMembers } = body.data;
    const access = await shared().status();
    if (access === undefined) return reply.code(404).send({ error: 'no shared access' });
    const changed = await changePermissions(userId, () =>
      shared().setAllMembers(access.id, allMembers),
    );
    if (changed === undefined)
      return reply
        .code(409)
        .send({ error: 'the shared OpenCode access changed; reload and retry' });
    if (changed) await audit(userId, { action: 'all_members', accessId: access.id, allMembers });
    return reply.code(204).send();
  });

  app.put('/shared-opencode/grants/:userId', async (request, reply) => {
    const userId = viewerId(request);
    if (!(await administrator(userId))) return reply.code(403).send({ error: 'forbidden' });
    const params = grantParams.safeParse(request.params);
    const body = grantBody.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: 'invalid grant' });
    const person = params.data.userId;
    const { granted } = body.data;
    if (granted && !(await store.isActiveLocalUser(person)))
      return reply.code(400).send({ error: 'this person cannot be given the shared access' });
    const access = await shared().status();
    if (access === undefined) return reply.code(404).send({ error: 'no shared access' });
    const changed = await changePermissions(userId, () =>
      shared().setGrant(access.id, person, granted),
    );
    if (changed === undefined)
      return reply
        .code(409)
        .send({ error: 'the shared OpenCode access changed; reload and retry' });
    if (changed)
      await audit(userId, {
        action: granted ? 'granted' : 'revoked',
        accessId: access.id,
        userId: person,
      });
    return reply.code(204).send();
  });

  // Tokens per person and model of the turns the access served. Verity knows
  // no provider prices, so it reports tokens rather than amounts.
  app.get('/shared-opencode/usage', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!(await administrator(viewerId(request))))
      return reply.code(403).send({ error: 'forbidden' });
    const query = usageQuery.safeParse(request.query ?? {});
    if (!query.success) return reply.code(400).send({ error: 'days must be 7 or 30' });
    const { days } = query.data;
    const rows = await shared().usage(new Date(Date.now() - Number(days) * DAY_MS));
    const names = await store.userProfiles.displayNames([...new Set(rows.map((r) => r.userId))]);
    const people = new Map<
      string,
      { id: string; name: string | null; tokens: number; turns: number; models: unknown[] }
    >();
    for (const row of rows) {
      const tokens =
        row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheCreationTokens;
      const person = people.get(row.userId) ?? {
        id: row.userId,
        name: names.get(row.userId) ?? null,
        tokens: 0,
        turns: 0,
        models: [],
      };
      person.tokens += tokens;
      person.turns += row.turns;
      person.models.push({
        model: row.model,
        tokens,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        turns: row.turns,
      });
      people.set(row.userId, person);
    }
    const list = [...people.values()].sort((a, b) => b.tokens - a.tokens);
    return {
      days: Number(days),
      tokens: list.reduce((sum, person) => sum + person.tokens, 0),
      people: list,
    };
  });
}

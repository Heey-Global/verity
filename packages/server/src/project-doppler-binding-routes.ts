import type { FastifyInstance } from 'fastify';
import {
  DopplerBindingDefaultChangedError,
  DopplerConnectionTokenChangedError,
  DuplicateDopplerBindingError,
  SealedError,
  UnknownDopplerConnectionError,
  type EventStore,
  type ProjectDopplerBindingRecord,
} from '@verity/store';
import { z } from 'zod';

const projectParams = z.object({ id: z.string().min(1).max(200) }).strict();
const bindingParams = z
  .object({ id: z.string().min(1).max(200), bindingId: z.string().min(1).max(200) })
  .strict();
const slug = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u);
const addBody = z
  .object({
    connectionId: z.string().min(1).max(200),
    dopplerProject: slug,
    dopplerConfig: slug,
    connectionRevision: z.string().max(200).nullable().optional(),
  })
  .strict();
const patchBody = z.object({ isDefault: z.literal(true) }).strict();
const removeBody = z.object({ isDefault: z.boolean() }).strict().optional();

export interface DopplerBindingRouteContext {
  store: Pick<EventStore, 'getProject' | 'projectDopplerBindings' | 'dopplerConnections'>;
  /** Lists a config's secret names with a token, proving the token reads it. */
  listNames(input: {
    dopplerProject: string;
    dopplerConfig: string;
    token: Uint8Array;
  }): Promise<string[]>;
  /** Whether the store is sealed, so a connection's token cannot be read. */
  isSealed?: () => boolean;
  /** Whether the signed-in person administers the instance; absent, everyone
   *  does, as on an instance without accounts. */
  isAdministrator?: (localUserId: string | null | undefined) => Promise<boolean>;
}

function view(binding: ProjectDopplerBindingRecord) {
  return {
    id: binding.id,
    connectionId: binding.connectionId,
    connectionLabel: binding.connectionLabel,
    dopplerProject: binding.dopplerProject,
    dopplerConfig: binding.dopplerConfig,
    isDefault: binding.isDefault,
    // How agents address the binding's secrets (ADR 0031).
    reference: `${binding.dopplerProject}/${binding.dopplerConfig}`,
    createdAt: binding.createdAt.toISOString(),
  };
}

/**
 * A project's Doppler bindings (ADR 0031): any Doppler project and config from any
 * of the instance's connections, one of them the default. Reading them needs Code
 * in the project, and only administrators see the connection's label; changing them stays with administrators, since adding
 * one reads Doppler with the connection's instance token.
 */
export function installDopplerBindings(app: FastifyInstance, ctx: DopplerBindingRouteContext) {
  const list = async (projectId: string) =>
    (await ctx.store.projectDopplerBindings.list(projectId)).map(view);

  app.get('/projects/:id/doppler/bindings', async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid project id' });
    if ((await ctx.store.getProject(params.data.id)) === undefined)
      return reply.code(404).send({ error: 'project not found' });
    const bindings = await list(params.data.id);
    // The connection is the administrator's own Doppler access; a member sees
    // which config the project reads, and connects a token of their own for it.
    if ((await ctx.isAdministrator?.(request.localUserId)) === false)
      return {
        bindings: bindings.map(
          // eslint-disable-next-line @typescript-eslint/no-unused-vars -- destructure-omit
          ({ connectionLabel, ...binding }) => binding,
        ),
      };
    return { bindings };
  });

  app.post('/projects/:id/doppler/bindings', async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    const input = addBody.safeParse(request.body);
    if (!params.success || !input.success)
      return reply.code(400).send({ error: 'invalid Doppler binding' });
    const projectId = params.data.id;
    if ((await ctx.store.getProject(projectId)) === undefined)
      return reply.code(404).send({ error: 'project not found' });
    const connection = await ctx.store.dopplerConnections.get(input.data.connectionId);
    if (connection === undefined)
      return reply.code(404).send({ error: 'Doppler connection not found' });
    if (
      input.data.connectionRevision !== undefined &&
      input.data.connectionRevision !== (connection.tokenRevision ?? null)
    )
      return reply.code(409).send({
        error: new DopplerConnectionTokenChangedError().message,
        code: 'doppler_token_changed',
      });
    // A connection with an instance token must be able to read what it is bound to.
    if (connection.hasToken) {
      if (ctx.isSealed?.() === true) throw new SealedError();
      const token = await ctx.store.dopplerConnections.tokenBytes(connection.id);
      try {
        if (token === undefined)
          return reply.code(409).send({
            error: new DopplerConnectionTokenChangedError().message,
            code: 'doppler_token_changed',
          });
        await ctx.listNames({
          dopplerProject: input.data.dopplerProject,
          dopplerConfig: input.data.dopplerConfig,
          token,
        });
      } catch {
        return reply.code(400).send({
          error: `${connection.label} cannot read the Doppler config ${input.data.dopplerProject}/${input.data.dopplerConfig}`,
        });
      } finally {
        token?.fill(0);
      }
    }
    try {
      const added = await ctx.store.projectDopplerBindings.add(
        projectId,
        input.data,
        connection.tokenRevision ?? null,
      );
      reply.code(201);
      return view(added);
    } catch (error) {
      if (error instanceof DopplerConnectionTokenChangedError)
        return reply.code(409).send({ error: error.message, code: 'doppler_token_changed' });
      if (error instanceof DuplicateDopplerBindingError)
        return reply.code(409).send({ error: error.message });
      if (error instanceof UnknownDopplerConnectionError)
        return reply.code(404).send({ error: error.message });
      throw error;
    }
  });

  app.patch('/projects/:id/doppler/bindings/:bindingId', async (request, reply) => {
    const params = bindingParams.safeParse(request.params);
    const input = patchBody.safeParse(request.body);
    if (!params.success || !input.success)
      return reply.code(400).send({ error: 'invalid Doppler binding' });
    if (!(await ctx.store.projectDopplerBindings.setDefault(params.data.id, params.data.bindingId)))
      return reply.code(404).send({ error: 'Doppler binding not found' });
    return { bindings: await list(params.data.id) };
  });

  app.delete('/projects/:id/doppler/bindings/:bindingId', async (request, reply) => {
    const params = bindingParams.safeParse(request.params);
    const input = removeBody.safeParse(request.body);
    if (!params.success || !input.success)
      return reply.code(400).send({ error: 'invalid Doppler binding' });
    try {
      if (
        !(await ctx.store.projectDopplerBindings.remove(
          params.data.id,
          params.data.bindingId,
          input.data?.isDefault,
        ))
      )
        return reply.code(404).send({ error: 'Doppler binding not found' });
    } catch (error) {
      if (error instanceof DopplerBindingDefaultChangedError)
        return reply.code(409).send({ error: error.message });
      throw error;
    }
    return reply.code(204).send();
  });
}

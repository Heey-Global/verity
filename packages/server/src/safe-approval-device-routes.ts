import {
  approvalDeviceEnrollmentSchema,
  deviceSignedApprovalSchema,
} from '@verity/secret-contracts';
import {
  assertSecretSafeOperation,
  enrollSafeApprovalDevice,
  listSafeApprovalDevices,
  removeSafeApprovalDevice,
  SafeApprovalRefusedError,
  SecretSafeOutdatedError,
  SecretSafeUnavailableError,
} from '@verity/vault';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

import { viewerId } from './view-state-routes.js';

export function createSafeApprovalDeviceClient(socketPath: string) {
  async function requireRegistry() {
    await assertSecretSafeOperation(socketPath, 'device-approval');
  }
  return {
    list: async () => {
      await requireRegistry();
      return listSafeApprovalDevices({ socketPath });
    },
    enroll: async (enrollment: Parameters<typeof enrollSafeApprovalDevice>[0]['enrollment']) => {
      await requireRegistry();
      return enrollSafeApprovalDevice({ socketPath, enrollment });
    },
    remove: async (approval: Parameters<typeof removeSafeApprovalDevice>[0]['approval']) => {
      await requireRegistry();
      return removeSafeApprovalDevice({ socketPath, approval });
    },
  };
}

export type SafeApprovalDeviceClient = ReturnType<typeof createSafeApprovalDeviceClient>;

function safeFailure(reply: FastifyReply, error: unknown) {
  if (
    error instanceof SecretSafeOutdatedError ||
    error instanceof SecretSafeUnavailableError ||
    (error instanceof SafeApprovalRefusedError &&
      (error.reason === 'unavailable' || error.reason === 'damaged' || error.reason === 'busy'))
  ) {
    return reply.code(503).send({ error: 'The Secret Safe device registry is unavailable.' });
  }
  if (error instanceof SafeApprovalRefusedError) {
    return reply
      .code(409)
      .send({ error: 'The Secret Safe refused this operation.', reason: error.reason });
  }
  throw error;
}

const removalBody = z.object({ approval: deviceSignedApprovalSchema }).strict();

/** Active paired users can see the instance registry. Mutations need device signatures. */
export function installSafeApprovalDeviceRoutes(
  app: FastifyInstance,
  safe: SafeApprovalDeviceClient,
) {
  app.get('/safe/approval-devices', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const { devices } = await safe.list();
      return { devices, personId: viewerId(request) };
    } catch (error) {
      return safeFailure(reply, error);
    }
  });

  app.post('/safe/approval-devices', async (request, reply) => {
    const input = approvalDeviceEnrollmentSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'Invalid device enrollment.' });
    if (input.data.enrollment.statement.device.personId !== viewerId(request)) {
      return reply.code(403).send({ error: 'You can only enroll a device for your own account.' });
    }
    try {
      const device = await safe.enroll(input.data);
      return reply.code(201).send({ device });
    } catch (error) {
      return safeFailure(reply, error);
    }
  });

  app.post('/safe/approval-devices/remove', async (request, reply) => {
    const input = removalBody.safeParse(request.body);
    if (!input.success || input.data.approval.statement.kind !== 'device-remove') {
      return reply.code(400).send({ error: 'Invalid signed device removal.' });
    }
    const { approval } = input.data;
    const personId = viewerId(request);
    try {
      const { devices } = await safe.list();
      if (
        !devices.some(
          (device) =>
            device.keyId === approval.statement.deviceKeyId && device.personId === personId,
        )
      ) {
        return reply.code(403).send({ error: 'A device on your account must sign this removal.' });
      }
      const removedKeyId = await safe.remove(approval);
      return { removedKeyId };
    } catch (error) {
      return safeFailure(reply, error);
    }
  });
}

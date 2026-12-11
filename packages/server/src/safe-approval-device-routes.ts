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
  onFirstUse?: () => Promise<void>,
) {
  app.get('/safe/approval-devices', async (request, reply) => {
    const personId = request.localUserId;
    if (personId == null)
      return reply.code(401).send({ error: 'An authenticated account is required.' });

    reply.header('cache-control', 'no-store');
    try {
      const { devices } = await safe.list();
      return { devices, personId };
    } catch (error) {
      return safeFailure(reply, error);
    }
  });

  app.post('/safe/approval-devices', async (request, reply) => {
    const personId = request.localUserId;
    if (personId == null)
      return reply.code(401).send({ error: 'An authenticated account is required.' });

    const input = approvalDeviceEnrollmentSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'Invalid device enrollment.' });
    const { statement } = input.data.enrollment;
    if (statement.kind !== 'device-enroll')
      return reply.code(400).send({ error: 'Invalid device enrollment.' });
    if (statement.device.personId !== personId) {
      return reply.code(403).send({ error: 'You can only enroll a device for your own account.' });
    }
    try {
      const device = await safe.enroll(input.data);
      if (device.addedBy.kind === 'first-use' && onFirstUse !== undefined) {
        try {
          await onFirstUse();
        } catch (error) {
          request.log.warn({ err: error }, 'Safe first-use notification failed after enrollment');
        }
      }
      return reply.code(201).send({ device });
    } catch (error) {
      return safeFailure(reply, error);
    }
  });

  app.post('/safe/approval-devices/remove', async (request, reply) => {
    const personId = request.localUserId;
    if (personId == null)
      return reply.code(401).send({ error: 'An authenticated account is required.' });

    const input = removalBody.safeParse(request.body);
    if (!input.success || input.data.approval.statement.kind !== 'device-remove') {
      return reply.code(400).send({ error: 'Invalid signed device removal.' });
    }
    const { approval } = input.data;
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

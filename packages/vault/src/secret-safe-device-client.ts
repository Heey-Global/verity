import type {
  ApprovalDeviceEnrollment,
  DeviceSignedApproval,
  RegisteredApprovalDevice,
} from '@verity/secret-contracts';
import type { z } from 'zod';
import {
  approvalDeviceEnrolledFrameSchema,
  approvalDeviceRemovedFrameSchema,
  approvalDevicesFrameSchema,
} from './safe-approval-devices.js';
import { approvalExchange, throwApprovalFailure } from './secret-http-service.js';

/** The Safe's approval devices and the newest entries of its registry log (ADR 0038). */
export async function listSafeApprovalDevices(options: {
  socketPath: string;
  timeoutMs?: number;
  includeSecurityAlerts?: true;
}): Promise<z.infer<typeof approvalDevicesFrameSchema>> {
  const answer = await approvalExchange(
    options.socketPath,
    { type: 'approval-devices', includeSecurityAlerts: options.includeSecurityAlerts },
    options.timeoutMs,
  );
  const frame = approvalDevicesFrameSchema.safeParse(answer);
  if (frame.success) return frame.data;
  return throwApprovalFailure(answer);
}

/** Relays a device's enrollment; throws {@link SafeApprovalRefusedError} with the reason. */
export async function enrollSafeApprovalDevice(options: {
  socketPath: string;
  enrollment: ApprovalDeviceEnrollment;
  timeoutMs?: number;
}): Promise<RegisteredApprovalDevice> {
  const answer = await approvalExchange(
    options.socketPath,
    { type: 'approval-device-enroll', enrollment: options.enrollment },
    options.timeoutMs,
  );
  const frame = approvalDeviceEnrolledFrameSchema.safeParse(answer);
  if (
    frame.success &&
    frame.data.device.keyId === options.enrollment.enrollment.statement.deviceKeyId
  ) {
    return frame.data.device;
  }
  return throwApprovalFailure(answer);
}

/** Relays a signed removal; throws {@link SafeApprovalRefusedError} with the reason. */
export async function removeSafeApprovalDevice(options: {
  socketPath: string;
  approval: DeviceSignedApproval;
  expectedSignerPersonId?: string;
  timeoutMs?: number;
}): Promise<string> {
  const answer = await approvalExchange(
    options.socketPath,
    {
      type: 'approval-device-remove',
      approval: options.approval,
      expectedSignerPersonId: options.expectedSignerPersonId,
    },
    options.timeoutMs,
  );
  const frame = approvalDeviceRemovedFrameSchema.safeParse(answer);
  const { statement } = options.approval;
  if (
    frame.success &&
    statement.kind === 'device-remove' &&
    frame.data.keyId === statement.removedKeyId
  ) {
    return frame.data.keyId;
  }
  return throwApprovalFailure(answer);
}

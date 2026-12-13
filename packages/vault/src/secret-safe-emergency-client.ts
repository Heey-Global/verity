import { SAFE_EMERGENCY_STOP_OPERATION } from '@verity/secret-contracts';
import {
  approvalExchange,
  assertSecretSafeOperation,
  throwApprovalFailure,
} from './secret-http-service.js';
import { emergencyAnswerSchema, type SafeEmergencyRequest } from './secret-safe-emergency.js';

export function assertSafeEmergencyCapability(socketPath: string) {
  return assertSecretSafeOperation(socketPath, SAFE_EMERGENCY_STOP_OPERATION);
}

export async function accessSafeEmergency(socketPath: string, request: SafeEmergencyRequest) {
  const answer = await approvalExchange(socketPath, { type: 'emergency-stop', request });
  const result = emergencyAnswerSchema.safeParse(answer);
  if (!result.success) return throwApprovalFailure(answer);
  const { state, incidents, through, delivered, checkpointed } = result.data;
  if (request.action === 'status' || request.action === 'stop' || request.action === 'resume') {
    if (
      state?.projectId !== request.projectId ||
      (request.action === 'stop' && !state.stopped) ||
      (request.action === 'resume' && state.stopped)
    )
      return throwApprovalFailure(answer);
  }
  if (
    (request.action === 'incidents' && (incidents === undefined || through === undefined)) ||
    (request.action === 'delivery-status' && delivered === undefined) ||
    (request.action === 'delivered' && checkpointed === undefined) ||
    (request.action === 'attempt' && result.data.triggered === undefined)
  )
    return throwApprovalFailure(answer);
  return result.data;
}

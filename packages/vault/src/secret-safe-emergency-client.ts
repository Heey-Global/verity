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
  return result.data;
}

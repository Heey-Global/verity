import {
  managedDevServerApprovalRequestSchema,
  trustedCliRequestSchema,
  type DeviceSignedApproval,
} from '@verity/secret-contracts';
import type { z } from 'zod';

import { approvalExchange, throwApprovalFailure } from './secret-http-service.js';
import { cliReleaseAnswerSchema, type SafeCliDelivery } from './secret-safe-cli-release.js';

interface ReleaseOptions {
  socketPath: string;
  projectId: string;
  deliveries: readonly SafeCliDelivery[];
  approval?: DeviceSignedApproval;
  timeoutMs?: number;
}

function requestRelease(
  type: 'cli-release' | 'dev-server-release',
  { socketPath, timeoutMs, ...request }: ReleaseOptions & { request: unknown },
) {
  return approvalExchange(socketPath, { type, ...request }, timeoutMs ?? 120_000).then((answer) => {
    const parsed = cliReleaseAnswerSchema.safeParse(answer);
    if (
      parsed.success &&
      parsed.data.deliveries.length === request.deliveries.length &&
      parsed.data.deliveries.every(
        (entry, index) => entry.delivery === request.deliveries[index]?.delivery,
      )
    ) {
      return parsed.data.deliveries;
    }
    return throwApprovalFailure(answer);
  });
}

export function releaseSafeCliSecrets(
  options: ReleaseOptions & { request: z.input<typeof trustedCliRequestSchema> },
) {
  return requestRelease('cli-release', options);
}

export function releaseSafeDevServerSecrets(
  options: ReleaseOptions & { request: z.input<typeof managedDevServerApprovalRequestSchema> },
) {
  return requestRelease('dev-server-release', options);
}

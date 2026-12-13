// A project's Secret Safe emergency stop (docs/adr/0038-device-signed-approvals.md): its
// state, a manual stop, and a resume signed on an approval device. The Server answers
// only people with Manage on the project.
import {
  emergencyStopStateSchema,
  type DeviceSignedApproval,
  type EmergencyStopCause,
  type EmergencyStopState,
} from '@verity/secret-contracts';

import type { TransportRequestInit } from './api.js';

export type { EmergencyStopCause, EmergencyStopState };

type Request = (path: string, init: TransportRequestInit) => Promise<Response>;

const path = (projectId: string) =>
  `/projects/${encodeURIComponent(projectId)}/safe-secrets/emergency-stop`;

export function safeEmergencyStopClient(request: Request) {
  // The Safe answers for the project in the path. A state naming another one would mean
  // the Server mixed up answers, and a resume signed for it would name the wrong stop.
  const parse = async (projectId: string, res: Response): Promise<EmergencyStopState> => {
    const state = emergencyStopStateSchema.parse(await res.json());
    if (state.projectId !== projectId)
      throw new Error('The Secret Safe answered for another project.');
    return state;
  };
  return {
    get: async (projectId: string): Promise<EmergencyStopState> =>
      parse(projectId, await request(path(projectId), { method: 'GET' })),
    /** Needs no signature: a stop only takes capability away. */
    stop: async (projectId: string): Promise<EmergencyStopState> =>
      parse(projectId, await request(path(projectId), { method: 'POST' })),
    resume: async (projectId: string, approval: DeviceSignedApproval) =>
      parse(
        projectId,
        await request(`${path(projectId)}/resume`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ approval }),
        }),
      ),
  };
}

// The trap secret Verity sets up in a project (docs/adr/0038-device-signed-approvals.md):
// whether it is on, turning it off with a signed protection change, and on again. The
// Server answers only people with Manage on the project.
import type { DeviceSignedApproval } from '@verity/secret-contracts';
import { z } from 'zod';

import type { TransportRequestInit } from './api.js';

type Request = (path: string, init: TransportRequestInit) => Promise<Response>;

const safeDecoyStateSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('on'),
    secretId: z.string(),
    name: z.string(),
    version: z.number().int().positive(),
  }),
  z.object({
    state: z.literal('off'),
    turnedOff: z.object({ by: z.string(), at: z.string() }),
  }),
  /** None yet: the project keeps no secrets, or the Safe has no approval device. */
  z.object({ state: z.literal('none') }),
]);
export type SafeDecoyState = z.infer<typeof safeDecoyStateSchema>;

const path = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/safe-secrets/decoy`;

export function safeDecoyClient(request: Request) {
  const parse = async (res: Response) => safeDecoyStateSchema.parse(await res.json());
  return {
    get: async (projectId: string) => parse(await request(path(projectId), { method: 'GET' })),
    /** Lets Verity set up the trap again. */
    turnOn: async (projectId: string) => parse(await request(path(projectId), { method: 'POST' })),
    /** A signed `protection` statement of `none` for the trap; removes the trap secret. */
    turnOff: async (projectId: string, approval: DeviceSignedApproval) =>
      parse(
        await request(path(projectId), {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ approval }),
        }),
      ),
  };
}

import { z } from 'zod';

import { VerityApiError } from './api-error.js';
import type { TransportRequestInit } from './api.js';
import type { InstallationProof } from './installation-proof.js';

const nullable = z
  .number()
  .nullish()
  .transform((value) => value ?? null);

const pairedDeviceSchema = z.object({
  id: z.string().min(1),
  label: z.string().nullable(),
  createdAt: z.number(),
  // Optional on the wire: the app updates over the air and can reach a server
  // that predates last-seen stamping. Absent and "never seen" both read as null.
  lastSeenAt: nullable,
  // When a pairing that has not connected yet lapses; null once it has, and on
  // servers that predate pending pairings.
  pendingUntil: nullable,
  isCurrent: z.boolean(),
});
export type PairedDevice = z.infer<typeof pairedDeviceSchema>;

/** The Devices & Web Browsers list: listing, renaming, removing, and binding this
 *  device's installation key. */
export function pairedDevicesClient(
  request: (path: string, init: TransportRequestInit) => Promise<Response>,
) {
  const device = (id: string) => `/devices/${encodeURIComponent(id)}`;
  return {
    list: async (): Promise<PairedDevice[]> => {
      const res = await request('/devices', { method: 'GET' });
      return z.object({ devices: z.array(pairedDeviceSchema) }).parse(await res.json()).devices;
    },
    revoke: async (id: string): Promise<void> => {
      await request(device(id), { method: 'DELETE' });
    },
    /** Give a paired device a new display name. The server trims and bounds it to
     *  the same 1–100 characters a device may supply when it enrolls. */
    rename: async (id: string, label: string): Promise<void> => {
      await request(device(id), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label }),
      });
    },
    /** Bind this device's installation key to its own entry, once. `already-bound`
     *  is final too: the server never replaces a bound key. */
    bindInstallationKey: async (
      proof: InstallationProof,
    ): Promise<'bound' | 'already-bound' | 'unsupported'> => {
      try {
        await request('/devices/current/installation-key', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(proof),
        });
        return 'bound';
      } catch (error) {
        if (error instanceof VerityApiError && error.status === 409) return 'already-bound';
        // An older server has no such route: its router answers 404, or its route
        // policy refuses a member the unknown route with 403. Asked again later.
        if (error instanceof VerityApiError && (error.status === 404 || error.status === 403))
          return 'unsupported';
        throw error;
      }
    },
  };
}

import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { EventStore } from '@verity/store';
import { z } from 'zod';

import { readBounded, writeDurable } from './backup/repository.js';
import type { PushSender } from './push-sender.js';
import type { SafeApprovalDeviceClient } from './safe-approval-device-routes.js';

const pendingAlertSchema = z.object({
  event: z.enum(['first-use', 'reset']),
  accepted: z.array(z.string()),
});
const checkpointSchema = z.record(z.string(), z.union([z.literal('complete'), pendingAlertSchema]));
const INTERVAL_MS = 60_000;
const CHECKPOINT_BYTES = 2 * 1024 * 1024;

type Options = {
  registry: Pick<SafeApprovalDeviceClient, 'list'>;
  store: Pick<EventStore, 'listDevicePushTokens'>;
  sender: Pick<PushSender, 'send'>;
  statePath: string;
  signal?: AbortSignal;
};

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** The Safe log is the source of truth. Persist accepted tickets individually before retrying. */
export async function deliverSafeApprovalDeviceAlerts(options: Options): Promise<void> {
  const { log, securityAlerts } = await options.registry.list();
  const current = new Map<string, z.infer<typeof pendingAlertSchema>['event']>();
  for (const entry of securityAlerts ?? log) {
    if (entry.event === 'first-use' || entry.event === 'reset')
      current.set(digest([entry.event, entry.at, entry.keyId]), entry.event);
  }
  const existing = await readBounded(options.statePath, CHECKPOINT_BYTES).catch(
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    },
  );
  const state: z.infer<typeof checkpointSchema> =
    existing === undefined ? {} : checkpointSchema.parse(JSON.parse(existing.toString('utf8')));
  let changed = false;
  for (const [id, entry] of Object.entries(state)) {
    if (entry === 'complete' && !current.has(id)) {
      delete state[id];
      changed = true;
    }
  }
  for (const [id, event] of current) {
    if (state[id] === undefined) {
      state[id] = { event, accepted: [] };
      changed = true;
    }
  }
  const outstanding = Object.entries(state).flatMap(([id, entry]) =>
    entry === 'complete' ? [] : [{ id, entry }],
  );
  if (!changed && outstanding.length === 0) return;
  await mkdir(dirname(options.statePath), { recursive: true, mode: 0o700 });
  const save = () => {
    const bytes = Buffer.from(JSON.stringify(state));
    if (bytes.length > CHECKPOINT_BYTES) throw new Error('Safe approval alert checkpoint is full');
    return writeDurable(options.statePath, bytes, false);
  };
  if (changed) await save();
  if (outstanding.length === 0) return;
  const recipients = (await options.store.listDevicePushTokens()).map((token) => ({
    token,
    id: digest([token.authTokenId, token.expoToken]),
  }));
  const currentRecipients = new Set(recipients.map(({ id }) => id));
  for (const { id, entry } of outstanding) {
    const accepted = new Set(entry.accepted.filter((id) => currentRecipients.has(id)));
    let pending = false;
    for (const { token, id: recipient } of recipients) {
      if (options.signal?.aborted === true) return;
      if (accepted.has(recipient)) continue;
      const reset = entry.event === 'reset';
      const result = await options.sender.send(
        {
          title: reset ? 'Secret Safe approval devices reset' : 'Secret Safe device registered',
          body: reset
            ? 'The approval device registry was reset on this server.'
            : 'A device has been registered as the first approval device on this server.',
          categoryId: 'safe-approval-device',
          data: {
            kind: reset ? 'safe-approval-device-reset' : 'safe-approval-device-first-use',
            eventId: id,
          },
          priority: 'high',
          sound: 'default',
        },
        [token],
      );
      if (result.ticketsAccepted === 0 && result.pruned === 0) {
        pending = true;
        continue;
      }
      accepted.add(recipient);
      state[id] = { event: entry.event, accepted: [...accepted] };
      await save();
    }
    if (!pending) {
      state[id] = 'complete';
      await save();
    }
  }
}

export function startSafeApprovalDeviceAlerts(
  options: Options & { onError: (error: unknown) => void },
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  const poll = () => {
    pending = deliverSafeApprovalDeviceAlerts({ ...options, signal: controller.signal })
      .catch(options.onError)
      .finally(() => {
        if (!controller.signal.aborted) {
          timer = setTimeout(poll, INTERVAL_MS);
          timer.unref();
        }
      });
  };
  poll();
  return async () => {
    controller.abort();
    clearTimeout(timer);
    await pending;
  };
}

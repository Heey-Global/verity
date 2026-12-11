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
const MAX_PENDING_ALERTS = 256;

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
  const registry = await options.registry.list().then(
    (result) => ({ result }) as const,
    (error: unknown) => ({ error }) as const,
  );
  const current = new Map<string, z.infer<typeof pendingAlertSchema>['event']>();
  if ('result' in registry) {
    for (const entry of registry.result.securityAlerts ?? registry.result.log) {
      if (entry.event === 'first-use' || entry.event === 'reset')
        current.set(digest([entry.event, entry.at, entry.keyId]), entry.event);
    }
  }
  const reportRegistryFailure = () => {
    if ('error' in registry) throw registry.error;
  };
  const existing = await readBounded(options.statePath, CHECKPOINT_BYTES).catch(
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    },
  );
  const state: z.infer<typeof checkpointSchema> =
    existing === undefined ? {} : checkpointSchema.parse(JSON.parse(existing.toString('utf8')));
  const recipients = (await options.store.listDevicePushTokens()).map((token) => ({
    token,
    id: digest([token.authTokenId, token.expoToken]),
  }));
  const currentRecipients = new Set(recipients.map(({ id }) => id));
  let changed = false;
  let pendingCount = 0;
  for (const [id, entry] of Object.entries(state)) {
    if (entry === 'complete') {
      if ('result' in registry && !current.has(id)) {
        delete state[id];
        changed = true;
      }
      continue;
    }
    const accepted = entry.accepted.filter((recipient) => currentRecipients.has(recipient));
    if (currentRecipients.size === accepted.length) {
      if ('error' in registry || current.has(id)) state[id] = 'complete';
      else delete state[id];
      changed = true;
      continue;
    }
    pendingCount += 1;
    if (accepted.length !== entry.accepted.length) {
      state[id] = { ...entry, accepted };
      changed = true;
    }
  }
  for (const [id, event] of current) {
    if (state[id] !== undefined) continue;
    if (pendingCount >= MAX_PENDING_ALERTS) break;
    state[id] = { event, accepted: [] };
    if (Buffer.byteLength(JSON.stringify(state)) > CHECKPOINT_BYTES) {
      delete state[id];
      break;
    }
    pendingCount += 1;
    changed = true;
  }
  const outstanding = Object.entries(state).flatMap(([id, entry]) =>
    entry === 'complete' ? [] : [{ id, entry }],
  );
  if (!changed && outstanding.length === 0) return reportRegistryFailure();
  await mkdir(dirname(options.statePath), { recursive: true, mode: 0o700 });
  const save = () => {
    const bytes = Buffer.from(JSON.stringify(state));
    if (bytes.length > CHECKPOINT_BYTES) throw new Error('Safe approval alert checkpoint is full');
    return writeDurable(options.statePath, bytes, false);
  };
  if (changed) await save();
  for (const { id, entry } of outstanding) {
    const accepted = new Set(entry.accepted);
    let pending = false;
    for (const { token, id: recipient } of recipients) {
      if (options.signal?.aborted === true) return;
      if (accepted.has(recipient)) continue;
      const next = { event: entry.event, accepted: [...accepted, recipient] };
      const previous = state[id];
      state[id] = next;
      const fits = Buffer.byteLength(JSON.stringify(state)) <= CHECKPOINT_BYTES;
      if (previous === undefined) delete state[id];
      else state[id] = previous;
      if (!fits) {
        pending = true;
        continue;
      }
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
      state[id] = next;
      await save();
    }
    if (!pending) {
      state[id] = 'complete';
      await save();
    }
  }
  reportRegistryFailure();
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

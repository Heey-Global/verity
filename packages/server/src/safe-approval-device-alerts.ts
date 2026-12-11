import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { EventStore } from '@verity/store';
import { z } from 'zod';

import { readBounded, writeDurable } from './backup/repository.js';
import type { PushSender } from './push-sender.js';
import type { SafeApprovalDeviceClient } from './safe-approval-device-routes.js';

const checkpointSchema = z.record(
  z.string(),
  z.union([z.literal('complete'), z.array(z.string())]),
);
const INTERVAL_MS = 60_000;

type Options = {
  registry: Pick<SafeApprovalDeviceClient, 'list'>;
  store: Pick<EventStore, 'listDevicePushTokens'>;
  sender: Pick<PushSender, 'send'>;
  statePath: string;
};

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** The Safe log is the source of truth. Persist accepted tickets individually before retrying. */
export async function deliverSafeApprovalDeviceAlerts(options: Options): Promise<void> {
  const { log } = await options.registry.list();
  const events = log.filter(({ event }) => event === 'first-use' || event === 'reset');
  const current = new Map(
    events.map((entry) => [digest([entry.event, entry.at, entry.keyId]), entry]),
  );
  const existing = await readBounded(options.statePath, 2 * 1024 * 1024).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
  const state =
    existing === undefined ? {} : checkpointSchema.parse(JSON.parse(existing.toString('utf8')));
  for (const id of Object.keys(state)) {
    if (!current.has(id)) delete state[id];
  }
  if ([...current.keys()].every((id) => state[id] === 'complete')) return;
  await mkdir(dirname(options.statePath), { recursive: true, mode: 0o700 });
  const save = () => writeDurable(options.statePath, Buffer.from(JSON.stringify(state)), false);
  const tokens = await options.store.listDevicePushTokens();
  for (const [id, entry] of current) {
    if (state[id] === 'complete') continue;
    const accepted = new Set(state[id] ?? []);
    let pending = false;
    for (const token of tokens) {
      // Identify the exact registration without writing Expo tokens to the checkpoint.
      const recipient = digest([token.authTokenId, token.expoToken]);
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
      state[id] = [...accepted];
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
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  const poll = () => {
    pending = deliverSafeApprovalDeviceAlerts(options)
      .catch(options.onError)
      .finally(() => {
        if (!stopped) {
          timer = setTimeout(poll, INTERVAL_MS);
          timer.unref();
        }
      });
  };
  poll();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await pending;
  };
}

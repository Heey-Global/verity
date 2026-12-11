import { createHash } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { EventStore } from '@verity/store';
import { z } from 'zod';

import { readBounded, writeDurable } from './backup/repository.js';
import type { PushSender } from './push-sender.js';
import type { SafeApprovalDeviceClient } from './safe-approval-device-routes.js';

const pendingAlertSchema = z.object({
  event: z.enum(['first-use', 'reset']),
  at: z.string(),
  accepted: z.array(z.string()),
});
const checkpointSchema = z.union([z.literal('complete'), pendingAlertSchema]);
const INTERVAL_MS = 60_000;
const CHECKPOINT_BYTES = 2 * 1024 * 1024;
const MAX_PENDING_ALERTS = 256;

type Options = {
  registry: Pick<SafeApprovalDeviceClient, 'list'>;
  store: Pick<EventStore, 'listActiveDevicePushTokens'>;
  sender: Pick<PushSender, 'send'>;
  statePath: string;
  signal?: AbortSignal;
  volatileCheckpoints?: Map<string, z.infer<typeof pendingAlertSchema>>;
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
  const current = new Map<string, Omit<z.infer<typeof pendingAlertSchema>, 'accepted'>>();
  if ('result' in registry) {
    for (const entry of registry.result.securityAlerts ?? registry.result.log) {
      if (entry.event === 'first-use' || entry.event === 'reset')
        current.set(digest([entry.event, entry.at, entry.keyId]), {
          event: entry.event,
          at: entry.at,
        });
    }
  }
  const completeHistory = 'result' in registry && registry.result.securityAlertsIncomplete !== true;
  const failures: unknown[] = 'error' in registry ? [registry.error] : [];
  const reportFailures = () => {
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Some Safe approval alerts failed');
  };
  await mkdir(options.statePath, { recursive: true, mode: 0o700 });
  const state = new Map<string, z.infer<typeof checkpointSchema>>();
  const unreadable = new Set<string>();
  const file = (id: string) => join(options.statePath, `${id}.json`);
  for (const name of await readdir(options.statePath)) {
    if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue;
    const id = name.slice(0, -5);
    try {
      const bytes = await readBounded(file(id), CHECKPOINT_BYTES);
      const entry = checkpointSchema.parse(JSON.parse(bytes.toString('utf8')));
      if (entry === 'complete' && completeHistory && !current.has(id)) {
        await rm(file(id), { force: true });
      } else {
        state.set(id, entry);
      }
    } catch (error) {
      failures.push(error);
      unreadable.add(id);
    }
  }
  const save = async (id: string, entry: z.infer<typeof checkpointSchema>) => {
    const bytes = Buffer.from(JSON.stringify(entry));
    if (bytes.length > CHECKPOINT_BYTES) throw new Error('Safe approval alert checkpoint is full');
    await writeDurable(file(id), bytes, false);
    state.set(id, entry);
  };
  for (const [id, entry] of options.volatileCheckpoints ?? []) state.set(id, entry);
  if (completeHistory) {
    // Preserve current Safe alerts even when one recipient keeps older alerts pending.
    const evicted = [...state.entries()]
      .flatMap(([id, entry]) =>
        entry !== 'complete' && !current.has(id) ? [{ id, at: entry.at }] : [],
      )
      .sort((a, b) => b.at.localeCompare(a.at));
    for (const { id } of evicted.slice(MAX_PENDING_ALERTS)) {
      await rm(file(id), { force: true });
      state.delete(id);
      options.volatileCheckpoints?.delete(id);
      failures.push(new Error('The Safe approval alert backlog exceeded retained history'));
    }
  }
  for (const [id, event] of current) {
    if (options.signal?.aborted === true) return;
    if (state.has(id) || unreadable.has(id)) continue;
    await save(id, { ...event, accepted: [] });
  }
  if ([...state.values()].every((entry) => entry === 'complete')) return reportFailures();
  const recipients = (await options.store.listActiveDevicePushTokens()).map((token) => ({
    token,
    id: digest([token.authTokenId, token.expoToken]),
  }));
  const currentRecipients = new Set(recipients.map(({ id }) => id));
  if (recipients.length === 0) return reportFailures();
  for (const [id, entry] of state) {
    if (entry === 'complete') continue;
    const accepted = new Set(
      entry.accepted.filter((recipient) => currentRecipients.has(recipient)),
    );
    let pending = false;
    for (const { token, id: recipient } of recipients) {
      if (options.signal?.aborted === true) return;
      if (accepted.has(recipient)) continue;
      const next = { ...entry, accepted: [...accepted, recipient] };
      if (Buffer.byteLength(JSON.stringify(next)) > CHECKPOINT_BYTES) {
        pending = true;
        continue;
      }
      const reset = entry.event === 'reset';
      const result = await options.sender
        .send(
          {
            title: reset ? 'Secret Safe approval devices reset' : 'Secret Safe device registered',
            body: reset
              ? `The approval device registry was reset on this server at ${entry.at}.`
              : `The first approval device was registered on this server at ${entry.at}.`,
            categoryId: 'safe-approval-device',
            data: {
              kind: reset ? 'safe-approval-device-reset' : 'safe-approval-device-first-use',
              eventId: id,
              occurredAt: entry.at,
            },
            priority: 'high',
            sound: 'default',
          },
          [token],
          async () => {
            const eligible = await options.store.listActiveDevicePushTokens(token.authTokenId);
            return eligible.filter((candidate) => candidate.expoToken === token.expoToken);
          },
        )
        .catch((error: unknown) => {
          failures.push(error);
          return undefined;
        });
      if (result === undefined || (result.ticketsAccepted === 0 && result.pruned === 0)) {
        pending = true;
        continue;
      }
      if (result.ticketsAccepted === 0) continue;
      accepted.add(recipient);
      options.volatileCheckpoints?.set(id, next);
      try {
        await save(id, next);
        options.volatileCheckpoints?.delete(id);
      } catch (error) {
        failures.push(error);
      }
    }
    const active = pending ? [] : await options.store.listActiveDevicePushTokens();
    const complete =
      !pending &&
      accepted.size > 0 &&
      active.every((token) => accepted.has(digest([token.authTokenId, token.expoToken])));
    if (complete || options.volatileCheckpoints?.has(id)) {
      try {
        await save(id, complete ? 'complete' : { ...entry, accepted: [...accepted] });
        options.volatileCheckpoints?.delete(id);
      } catch (error) {
        failures.push(error);
      }
    }
  }
  reportFailures();
}

export function startSafeApprovalDeviceAlerts(
  options: Options & { onError: (error: unknown) => void },
) {
  const controller = new AbortController();
  const volatileCheckpoints = new Map<string, z.infer<typeof pendingAlertSchema>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  const poll = () => {
    pending = deliverSafeApprovalDeviceAlerts({
      ...options,
      signal: controller.signal,
      volatileCheckpoints,
    })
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

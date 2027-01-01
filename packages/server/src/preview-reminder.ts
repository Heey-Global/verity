// Agents forget to show what they built. When a turn ends with a web server running that
// no preview names, its agent is reminded once (docs/PREVIEWS.md). Verity never guesses a
// card of its own: it cannot tell a website from the API behind it.
import type { AgentEvent } from '@verity/events';
import type { EventStore } from '@verity/store';
import type { SessionDevServer } from './listening-ports.js';

export interface PreviewReminderDeps {
  store: Pick<
    EventStore,
    | 'getSession'
    | 'getEventsAfter'
    | 'listRunningTurns'
    | 'promptInitiatorAt'
    | 'managedDevServers'
    | 'sessionPreviews'
  >;
  listServers(sessionId: string): Promise<SessionDevServer[]>;
  dispatch(
    sessionId: string,
    prompt: string,
    options: { displayPrompt: string; initiatedBy?: { userId: string } },
  ): Promise<unknown>;
  log?: (message: string, detail?: Record<string, unknown>) => void;
}

export const PREVIEW_REMINDER_DISPLAY = 'Show running servers as previews';

export function previewReminderPrompt(servers: readonly { name: string; managed: boolean }[]) {
  const names = servers.map((server) => `"${server.name}"`).join(', ');
  const unmanaged = servers.some((server) => !server.managed);
  return (
    `Automatic note from Verity, not from the user: ${names} still ${servers.length === 1 ? 'runs' : 'run'} in this session, but the user has no preview of ${servers.length === 1 ? 'it' : 'them'}. ` +
    'If there is something to look at, show it with verity_preview_show. If it only serves another preview, report it there with helper: true. If nobody needs it any more, stop it. ' +
    (unmanaged ? 'A server started directly has to be set up with verity dev-server first. ' : '') +
    'Change nothing else and answer with one short sentence.'
  );
}

/** A turn that ran to its end and leaves no question for the user to answer first. */
export function endedWithoutQuestion(events: readonly AgentEvent[]): boolean {
  const last = events.findLastIndex((event) =>
    ['result', 'interrupted', 'error'].includes(event.t),
  );
  return events[last]?.t === 'result' && !events.some((event) => event.t === 'choices');
}

export function createPreviewReminder(deps: PreviewReminderDeps) {
  let running = new Map<string, number>();
  let busy = false;

  const check = async (sessionId: string, promptSeq: number): Promise<void> => {
    const servers = (await deps.listServers(sessionId)).filter(
      (server) => server.scope !== 'project',
    );
    if (servers.length === 0) return;
    const session = await deps.store.getSession(sessionId);
    if (!session || session.planning === 'active') return;
    const known = new Set(
      (await deps.store.sessionPreviews.list(sessionId)).map((preview) => preview.serverId),
    );
    const missing: { key: string; name: string; managed: boolean }[] = [];
    for (const server of servers) {
      const instance = server.managedInstanceId
        ? await deps.store.managedDevServers.getInstance(server.managedInstanceId)
        : undefined;
      if (instance && known.has(instance.serverId)) continue;
      const entry = instance && (await deps.store.managedDevServers.get(instance.serverId));
      const key = instance ? `server:${instance.serverId}` : `port:${String(server.port)}`;
      if (!missing.some((other) => other.key === key))
        missing.push({ key, name: entry?.name ?? server.name, managed: instance !== undefined });
    }
    if (missing.length === 0) return;
    const events = await deps.store.getEventsAfter(sessionId, promptSeq);
    if (!endedWithoutQuestion(events.map(({ event }) => event))) return;
    const claimed: typeof missing = [];
    for (const server of missing)
      if (await deps.store.sessionPreviews.claimReminder(sessionId, server.key))
        claimed.push(server);
    if (claimed.length === 0) return;
    const initiatedBy = await deps.store.promptInitiatorAt(sessionId, promptSeq);
    try {
      await deps.dispatch(sessionId, previewReminderPrompt(claimed), {
        displayPrompt: PREVIEW_REMINDER_DISPLAY,
        ...(initiatedBy ? { initiatedBy } : {}),
      });
    } catch (error) {
      // The user was faster; their turn's end is the next chance.
      for (const server of claimed)
        await deps.store.sessionPreviews.releaseReminder(sessionId, server.key);
      deps.log?.('verity: preview reminder deferred', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return {
    /** Compares the running turns with the last call; a session that left it just ended one. */
    async tick(): Promise<void> {
      if (busy) return;
      busy = true;
      try {
        const now = new Map(
          (await deps.store.listRunningTurns()).map((turn) => [turn.sessionId, turn.promptSeq]),
        );
        const ended = [...running].filter(([sessionId]) => !now.has(sessionId));
        running = now;
        for (const [sessionId, promptSeq] of ended)
          await check(sessionId, promptSeq).catch((error: unknown) =>
            deps.log?.('verity: preview reminder failed', {
              sessionId,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
      } finally {
        busy = false;
      }
    },
  };
}

import type { EventStore } from '@verity/store';
import type { ManagedDevServerManager } from './managed-dev-server-manager.js';
import type { ProjectActivitySnapshot } from './project-idle-sleep.js';

/** What an update may interrupt, as the person who asked for it saw it. */
export interface UpdateConsent {
  services: string[];
  previews: string[];
}

/** One thing that runs in the sandbox, named for the person looking at it. */
export interface UpdateActivity {
  kind: 'session' | 'dev_server' | 'preview';
  name: string;
  previews?: ('local' | 'public')[];
  /** It cannot start again on its own: its secret approval no longer covers a start. */
  needsApproval?: boolean;
}

const previewKeys = (snapshot: ProjectActivitySnapshot): string[] => [
  ...new Set(
    snapshot.observations.filter((o) => o.reason === 'preview').map((o) => o.shareId ?? o.source),
  ),
];

export function consentTo(
  snapshot: ProjectActivitySnapshot,
  services: readonly string[],
): UpdateConsent {
  return { services: [...services], previews: previewKeys(snapshot) };
}

/**
 * Whether everything observed was agreed to. Less running than agreed is fine;
 * a turn never is, because stopping one needs its own decision. Activity that
 * could not be checked is not judged here: callers wait for it instead.
 */
export function withinConsent(
  snapshot: ProjectActivitySnapshot,
  services: readonly string[],
  consent: UpdateConsent,
): boolean {
  return (
    !snapshot.observations.some((o) => o.reason === 'turn') &&
    // A server that cannot be named cannot be matched against the agreement.
    (services.length > 0 || !snapshot.observations.some((o) => o.reason === 'dev_server')) &&
    services.every((name) => consent.services.includes(name)) &&
    previewKeys(snapshot).every((key) => consent.previews.includes(key))
  );
}

/** Never show an internal identifier, even when someone named a thing after one. */
const displayName = (name: string | null | undefined, fallback: string) =>
  (name?.trim() || fallback)
    .replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/giu, fallback)
    .slice(0, 100);

/** Names what a snapshot observed. For administrators only: it carries names of
 *  sessions, so it must never enter a shared cache or a broadcast. */
export async function describeUpdateActivity(input: {
  projectId: string;
  snapshot: ProjectActivitySnapshot;
  sessions: readonly { sessionId: string; name?: string | null }[];
  store: Pick<EventStore, 'managedDevServers' | 'listPublicPreviewShares'>;
  devServers: Pick<ManagedDevServerManager, 'view'> | undefined;
}): Promise<UpdateActivity[]> {
  const { snapshot, store } = input;
  const activity: UpdateActivity[] = snapshot.observations
    .filter((o) => o.reason === 'turn')
    .map((o) => ({
      kind: 'session',
      name: displayName(
        input.sessions.find((session) => session.sessionId === o.sessionId)?.name,
        'another session',
      ),
    }));
  if (observesDevServer(snapshot) && store.managedDevServers) {
    const [instances, shares] = await Promise.all([
      store.managedDevServers.listInstances({ projectId: input.projectId, desired: 'running' }),
      store.listPublicPreviewShares(input.projectId),
    ]);
    // One server can run in several sessions; the reader knows it as one.
    const servers = new Map<string, { name: string; previews: Set<string>; approval: boolean }>();
    for (const instance of instances) {
      const known = servers.get(instance.serverId);
      const server = known ?? {
        name: displayName(
          (await store.managedDevServers.get(instance.serverId))?.name,
          'a dev server',
        ),
        previews: new Set<string>(),
        approval: false,
      };
      servers.set(instance.serverId, server);
      if (instance.localAccess) server.previews.add('local');
      if (shares.some((s) => s.managedInstanceId === instance.id && s.state === 'active'))
        server.previews.add('public');
      // Recovery refuses a server whose secrets need a new approval, so say so first.
      if (!server.approval && instance.lastRunSecretBindings.length > 0)
        server.approval =
          (await input.devServers
            ?.view(instance.sessionId)
            .then((views) => views.some((view) => view.id === instance.serverId && !view.approved))
            .catch(() => false)) === true;
    }
    for (const server of servers.values()) {
      const previews = (['local', 'public'] as const).filter((kind) => server.previews.has(kind));
      activity.push({
        kind: 'dev_server',
        name: server.name,
        ...(previews.length ? { previews } : {}),
        ...(server.approval ? { needsApproval: true } : {}),
      });
    }
  }
  for (const source of ['local_preview', 'public_preview'] as const)
    if (snapshot.observations.some((o) => o.reason === 'preview' && o.source === source))
      activity.push({
        kind: 'preview',
        name: source === 'local_preview' ? 'Local preview' : 'Public preview',
      });
  return activity;
}

/** A server whose liveness check is late still is the project's dev server. */
export function observesDevServer(snapshot: ProjectActivitySnapshot): boolean {
  return snapshot.observations.some(
    (o) => o.reason === 'dev_server' || o.source === 'dev_server_unverified',
  );
}

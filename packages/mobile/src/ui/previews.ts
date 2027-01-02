import type {
  LocalPreviewShare,
  ManagedDevServer,
  PublicPreviewShare,
  SessionDevServer,
} from '../api.js';
import type { ToolCall } from '../happy/message.js';
import type { SessionPreview } from '../previews-api.js';
import { unwrapToolResult } from './toolResult.js';

export type PreviewKind = 'page' | 'folder' | 'website' | 'api';

export type PreviewSource =
  | { type: 'page'; previewId: string; path: string }
  | { type: 'folder'; path: string }
  | { type: 'server'; serverId: string }
  /** A server running past Verity, listed for Servers without reported previews. */
  | { type: 'port'; port: number };

/** One thing to look at, however it is served. */
export interface PreviewItem {
  key: string;
  name: string;
  kind: PreviewKind;
  startPage: string;
  source: PreviewSource;
}

export const PREVIEW_KIND_LABEL: Record<PreviewKind, string> = {
  page: 'Page',
  folder: 'Website',
  website: 'Website',
  api: 'API',
};

const folderPath = (path: string | null | undefined) => (!path || path === '.' ? '.' : path);
const fileName = (path: string) => path.split('/').pop() || path;

export function publicShareLive(share: PublicPreviewShare, now = Date.now()): boolean {
  return (
    ['creating', 'active', 'revoking'].includes(share.state) &&
    new Date(share.expiresAt).getTime() > now
  );
}

/** The session's live link to exactly this preview; `links` holds the whole project's. */
export function previewLink(
  sessionId: string,
  item: PreviewItem,
  links: readonly PublicPreviewShare[],
  servers: readonly ManagedDevServer[],
): PublicPreviewShare | undefined {
  const { source } = item;
  return links.find((link) => {
    // Another session's folder or port can have the same name and different content.
    if (link.sessionId !== sessionId || !publicShareLive(link)) return false;
    if (source.type === 'server') {
      const instance = servers.find((server) => server.id === source.serverId)?.instance;
      return instance != null && link.managedInstanceId === instance.id;
    }
    if (source.type === 'port')
      return (
        link.targetKind === 'dev-server' &&
        link.devServerId === null &&
        !link.managedInstanceId &&
        link.targetPort === source.port
      );
    return link.targetKind === 'static-folder' && folderPath(link.staticPath) === source.path;
  });
}

/** The address this page, folder or detected port has on the local network. */
export function previewLocalShare(
  item: PreviewItem,
  shares: readonly LocalPreviewShare[],
  now = Date.now(),
): LocalPreviewShare | undefined {
  const { source } = item;
  if (source.type === 'server') return undefined;
  return shares.find(
    (share) =>
      share.expiresAt.getTime() > now &&
      (source.type === 'port'
        ? share.targetPort === source.port
        : share.targetPort === null && folderPath(share.staticPath) === source.path),
  );
}

/**
 * What a session has to look at. `shown` is what its agent reported; null comes from a
 * Server without that, where everything Verity can find stands in for it. A live link to
 * something unreported is always listed, or nobody could end it.
 */
export function previewItems(input: {
  sessionId: string;
  shown: readonly SessionPreview[] | null;
  servers: readonly ManagedDevServer[];
  detected: readonly SessionDevServer[];
  links: readonly PublicPreviewShare[];
  localShares: readonly LocalPreviewShare[];
}): PreviewItem[] {
  const items: PreviewItem[] = [];
  const serverItem = (server: ManagedDevServer): PreviewItem => ({
    key: `server:${server.id}`,
    name: server.name,
    kind: 'website',
    startPage: '/',
    source: { type: 'server', serverId: server.id },
  });
  const folderItem = (path: string): PreviewItem => {
    const page = /\.html?$/iu.test(path);
    return {
      key: `folder:${path}`,
      name: path === '.' ? 'Session files' : fileName(path),
      kind: page ? 'page' : 'folder',
      startPage: '/',
      source: { type: 'folder', path },
    };
  };
  const portItem = (port: number, name: string): PreviewItem => ({
    key: `port:${String(port)}`,
    name,
    kind: 'website',
    startPage: '/',
    source: { type: 'port', port },
  });

  for (const preview of input.shown ?? []) {
    if (preview.kind === 'helper') continue;
    const base = {
      key: preview.id,
      name: preview.name,
      kind: preview.kind,
      startPage: preview.startPage,
    };
    if (preview.serverId !== null)
      items.push({ ...base, source: { type: 'server', serverId: preview.serverId } });
    else if (preview.path !== null)
      items.push({
        ...base,
        source:
          preview.kind === 'page'
            ? { type: 'page', previewId: preview.id, path: preview.path }
            : { type: 'folder', path: folderPath(preview.path) },
      });
  }
  const has = (candidate: PreviewItem) =>
    items.some((item) => {
      const [a, b] = [item.source, candidate.source];
      if (a.type === 'server' || b.type === 'server')
        return a.type === 'server' && b.type === 'server' && a.serverId === b.serverId;
      if (a.type === 'port' || b.type === 'port')
        return a.type === 'port' && b.type === 'port' && a.port === b.port;
      return a.path === b.path;
    });
  const add = (item: PreviewItem) => {
    if (!has(item)) items.push(item);
  };

  const links = input.links.filter(
    (link) => link.sessionId === input.sessionId && publicShareLive(link),
  );
  for (const server of input.servers)
    if (
      input.shown === null ||
      (server.instance && links.some((link) => link.managedInstanceId === server.instance?.id))
    )
      add(serverItem(server));
  if (input.shown === null) {
    for (const server of input.detected)
      if (!server.managedInstanceId && server.scope !== 'project')
        add(portItem(server.port, server.name));
    for (const share of input.localShares)
      if (share.staticPath !== null && share.expiresAt.getTime() > Date.now())
        add(folderItem(folderPath(share.staticPath)));
  }
  for (const link of links) {
    if (link.targetKind === 'static-folder') add(folderItem(folderPath(link.staticPath)));
    else if (!link.managedInstanceId && link.devServerId === null && link.targetPort != null)
      add(
        portItem(
          link.targetPort,
          input.detected.find((server) => server.port === link.targetPort)?.name ?? 'Website',
        ),
      );
  }
  return items;
}

/** The card an agent's report draws in the chat, read from its confirmed result. */
export function shownPreviewView(
  tool: ToolCall,
): { id: string; name: string; kind: PreviewKind } | undefined {
  if (tool.state !== 'completed') return undefined;
  const name = tool.name.replace(/^mcp__verity__/u, '').replace(/^verity_verity_/u, 'verity_');
  if (name !== 'verity_preview_show' && name !== 'verity_show_preview') return undefined;
  const result = unwrapToolResult(tool.result);
  const preview = result?.shown === true ? (result.preview as Record<string, unknown>) : undefined;
  if (
    !preview ||
    typeof preview.id !== 'string' ||
    typeof preview.name !== 'string' ||
    !Object.hasOwn(PREVIEW_KIND_LABEL, String(preview.kind))
  )
    return undefined;
  return { id: preview.id, name: preview.name, kind: preview.kind as PreviewKind };
}

import {
  previewLocalShare,
  type ManagedDevServer,
  type PreviewItem,
  type PublicPreviewShare,
  type VerityClient,
} from '@verity/mobile';

import {
  confirmAndApproveManagedServer,
  managedServerApproval,
  previewStartOptions,
} from '../project/managedServerApproval';
import { generatePreviewPin } from '../project/publicPreviewShare';

const START_POLL_MS = 1_000;
const START_LIMIT_MS = 90_000;

/** The user said no, or went away; nothing to report. */
export class PreviewCancelled extends Error {}
/** The app does not run; its agent can look at the cause. */
export class PreviewNotWorking extends Error {}

export interface PreviewContext {
  client: VerityClient;
  sessionId: string;
  /** Aborted when the view that asked closes. */
  signal: AbortSignal;
}

/** An address on the local network with what identifies it there. */
export interface PreviewAddress {
  shareId: string;
  url: string;
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new PreviewCancelled());
      },
      { once: true },
    );
  });

function stopIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new PreviewCancelled();
}

/** The address with the page to open, such as `/docs`. */
export function previewUrl(origin: string, startPage: string): string {
  return new URL(startPage, origin).toString();
}

/** The link for this device: the PIN in the address signs it in once. */
export function signedInLink(link: PublicPreviewShare, startPage: string): string | undefined {
  if (!link.publicOrigin) return undefined;
  const url = new URL(startPage, link.publicOrigin);
  url.searchParams.set('pin', link.pin);
  return url.toString();
}

/**
 * Starts the server behind a preview unless it runs, asking first when nobody allowed its
 * command, and waits until it answers on the network.
 */
async function runServer(
  { client, sessionId, signal }: PreviewContext,
  serverId: string,
): Promise<ManagedDevServer> {
  const find = (servers: readonly ManagedDevServer[] | null) => {
    const server = servers?.find((candidate) => candidate.id === serverId);
    if (!server) throw new PreviewNotWorking('This preview is no longer available.');
    return server;
  };
  let server = find(await client.listManagedDevServers(sessionId));
  stopIfAborted(signal);
  const running = () => ['running', 'starting'].includes(server.instance?.state ?? '');
  // Running for a link alone, from an older app: the local address needs the approval too.
  const linkOnly = () =>
    server.accessSwitches === true && !server.instance?.url && server.instance?.localOn === false;
  if (!server.approved && (!running() || server.instance?.awaitingApproval || linkOnly())) {
    const approved = await confirmAndApproveManagedServer(
      client,
      sessionId,
      server,
      managedServerApproval(server),
      previewStartOptions(server),
    );
    if (approved === null) throw new PreviewCancelled();
    server = find(approved);
  }
  stopIfAborted(signal);
  // `localOn` is off when it was started for a link alone, or from an older app.
  if (!running())
    server = await client.controlManagedDevServer(
      sessionId,
      serverId,
      'start',
      server.accessSwitches ? { local: true } : {},
    );
  else if (linkOnly()) server = await client.setManagedDevServerLocal(sessionId, serverId, true);
  for (const until = Date.now() + START_LIMIT_MS; ;) {
    const { instance } = server;
    if (instance?.state === 'running' && instance.url) return server;
    if (!instance || instance.state === 'crashed' || instance.state === 'stopped')
      throw new PreviewNotWorking(instance?.detail ?? 'It stopped while starting.');
    if (Date.now() >= until)
      throw new PreviewNotWorking(instance.detail ?? 'It did not start in time.');
    await pause(START_POLL_MS, signal);
    server = find(await client.listManagedDevServers(sessionId));
  }
}

/** Makes a preview reachable on the local network and answers its address. */
export async function localAddress(
  context: PreviewContext,
  item: PreviewItem,
): Promise<PreviewAddress> {
  const { client, sessionId, signal } = context;
  const { source } = item;
  if (source.type === 'server') {
    const { instance } = await runServer(context, source.serverId);
    const url = instance!.url!;
    const shareId =
      instance!.localShareId ??
      (await client.listSessionLocalPreviewShares(sessionId)).find(
        (share) => new URL(share.url).origin === new URL(url).origin,
      )?.id;
    if (!shareId) throw new Error('The network address changed. Try again.');
    return { shareId, url };
  }
  const existing = previewLocalShare(item, await client.listSessionLocalPreviewShares(sessionId));
  stopIfAborted(signal);
  const share =
    existing ??
    (await client.createSessionLocalPreviewShare(
      sessionId,
      source.type === 'port' ? { targetPort: source.port } : { staticPath: source.path },
    ));
  return { shareId: share.id, url: share.url };
}

/** Creates the link to a preview; only ever called for a tap on "Create link". */
export async function createLink(
  context: PreviewContext,
  item: PreviewItem,
  ttlSeconds: number,
): Promise<PublicPreviewShare> {
  const { client, sessionId, signal } = context;
  const access = { pin: generatePreviewPin(), ttlSeconds };
  const { source } = item;
  let link: PublicPreviewShare;
  if (source.type === 'server') {
    const { instance } = await runServer(context, source.serverId);
    link = await client.createSessionPortPreviewShare(sessionId, {
      ...access,
      targetPort: instance!.sandboxPort,
      managedInstanceId: instance!.id,
    });
  } else if (source.type === 'port')
    link = await client.createSessionPortPreviewShare(sessionId, {
      ...access,
      targetPort: source.port,
    });
  else
    link = await client.createSessionStaticPreviewShare(sessionId, {
      ...access,
      staticPath: source.path,
    });
  // Closed meanwhile: nobody would see the link or its PIN, so none stays.
  if (signal.aborted) {
    await client.stopPublicPreviewShare(link.id);
    throw new PreviewCancelled();
  }
  return link;
}

export function previewErrorText(caught: unknown): string {
  const message = caught instanceof Error ? caught.message : '';
  if (/NSURLErrorDomain:-1009:NO_AUTH_CHALLENGE/u.test(message))
    return 'The connection to Verity is unavailable. Check your phone’s connection and try again.';
  if (/Uplink refused public preview: internal/u.test(message))
    return 'The link could not be created. Please try again later.';
  return message || 'Something went wrong. Try again.';
}

/** What the agent is asked when a preview does not run. */
export function fixPreviewPrompt(item: PreviewItem, reason: string | undefined): string {
  const detail = reason ? ` (${reason})` : '';
  return item.source.type === 'server'
    ? `The preview "${item.name}" isn't working${detail}. Read its output with verity dev-server logs, fix the cause and start it again.`
    : `The preview "${item.name}" isn't working${detail}. Fix it and show it again.`;
}

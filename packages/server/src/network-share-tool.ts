// The agent tool for network share folders granted to a project. Every call is
// checked against the project's current grant, so a revoked or downgraded
// folder stops working for running sessions with their next call.
import {
  networkSharePathWithin,
  NetworkShareGrantBusyError,
  type EventStore,
  type ProjectNetworkShareFolderRecord,
} from '@verity/store';
import {
  escapedNetworkSharePath,
  networkShareNeedsApproval,
  networkShareRequestSchema,
  type NetworkShareRequest,
} from './network-share-request.js';

import { createHash } from 'node:crypto';

import {
  networkShareLevelAllows,
  networkShareLevels,
  type NetworkShareActor,
  type NetworkShareLevelOf,
} from './network-share-access.js';

import { createNetworkShareTransfers } from './network-share-transfers.js';
import { uploadFromWorktree } from './network-share-upload.js';
import { downloadToWorktree } from './network-share-download.js';
import {
  assertProjectTransportAuthority,
  projectTransportSignal,
} from './project-transport-authority.js';

export { SIGN_IN_PAUSE_MS } from './network-share-operations.js';
import {
  createNetworkShareOperations,
  NetworkShareRefusal,
  networkShareRelativeTo,
  type ResolvedNetworkShareItem,
} from './network-share-operations.js';
import {
  NetworkShareError,
  isNetworkShareMetadataVersion,
  type ApprovedSmbFile,
  SmbClient,
  type NetworkShareClient,
  type SmbTarget,
} from './network-share-smb.js';
import {
  ControlPlaneSessionAuthorityError,
  ControlPlaneSessionToolError,
} from './session-handoff-tool.js';

type DeleteSummary = { digest: string; files: number; folders: number; bytes: number };

function approvedTree(snapshot?: string): DeleteSummary | undefined {
  if (snapshot === undefined) return undefined;
  try {
    return (JSON.parse(snapshot) as { tree?: DeleteSummary } | null)?.tree;
  } catch {
    return undefined;
  }
}

function approvedFile(snapshot?: string): ApprovedSmbFile | undefined {
  if (!snapshot) return undefined;
  try {
    return (JSON.parse(snapshot) as { file?: ApprovedSmbFile } | null)?.file;
  } catch {
    return undefined;
  }
}

/**
 * What an approval covers: the grants as the user saw them, the item, the
 * version it changes and, for a replace, the exact new bytes. Any other request
 * under the same card no longer matches.
 */
function approvalBinding(
  resolved: Required<Pick<Resolved, 'folder' | 'sharePath'>> & Resolved,
  tree?: DeleteSummary,
  file?: ApprovedSmbFile,
): string {
  const { request, folder, sharePath, destination } = resolved;
  return JSON.stringify({
    action: request.action,
    folderId: folder.id,
    revision: folder.revision,
    path: sharePath,
    ...(tree === undefined ? {} : { tree }),
    ...(file === undefined ? {} : { file }),
    ...('kind' in request ? { kind: request.kind } : {}),
    ...('expectedVersion' in request ? { expectedVersion: request.expectedVersion } : {}),
    ...('content' in request
      ? {
          content: createHash('sha256')
            .update(`${request.encoding ?? 'utf8'}:${request.content}`)
            .digest('hex'),
        }
      : {}),
    ...(destination === undefined
      ? {}
      : {
          destination: {
            folderId: destination.folder.id,
            revision: destination.folder.revision,
            path: destination.sharePath,
          },
        }),
  });
}

/** How much of a replacement's text the card previews; the full request stays available. */
const PREVIEW_CHARACTERS = 600;

/** The approval card's account of a change, in the user's terms. */
interface NetworkSharePresentation {
  /**
   * `delete_tree` is a recursive deletion. It is a separate action because
   * app versions without it would otherwise describe it as an empty-folder
   * delete; they reject unknown actions and show the raw request instead.
   */
  action: 'update' | 'rename' | 'move' | 'delete' | 'delete_tree';
  kind: 'file' | 'folder';
  /** The share's name in Verity. */
  share: string;
  /**
   * The share's name, then each folder down to the item. Kept as separate
   * names: a name may itself contain the separator a joined string would use,
   * and the card must not show a different place than the one approved.
   */
  location: string[];
  /** Where a rename or move puts the item, in the same form. */
  destination?: string[];
  /** A replacement's size and, when it is text, its beginning. */
  content?: { bytes: number; preview?: string };
  recursiveDelete?: Omit<DeleteSummary, 'digest'>;
}

/** The first `count` characters of `text`, without walking the rest of it. */
function firstCharacters(text: string, count: number): string {
  let result = '';
  let taken = 0;
  for (const character of text) {
    if (taken++ === count) break;
    result += character;
  }
  return result;
}

type NetworkShareLogAction = 'create' | 'update' | 'create_folder' | 'rename' | 'move' | 'delete';

type Input = {
  projectId: string;
  sessionId: string;
  turnId: string;
  request: unknown;
  invocationId?: string;
  signal?: AbortSignal | undefined;
};

type Resolved = { request: NetworkShareRequest } & Partial<ResolvedNetworkShareItem>;

/** The tool's errors for a refusal: an unusable request, or a matter of access. */
function toolError(error: unknown): unknown {
  if (error instanceof NetworkShareGrantBusyError)
    return new ControlPlaneSessionToolError(error.message);
  if (!(error instanceof NetworkShareRefusal)) return error;
  return error.code === 'invalid'
    ? new ControlPlaneSessionToolError(error.message)
    : new ControlPlaneSessionAuthorityError(error.message);
}

function decode(request: { content: string; encoding?: 'utf8' | 'base64' | undefined }): Buffer {
  if (request.encoding !== 'base64') return Buffer.from(request.content, 'utf8');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(request.content) || request.content.length % 4 !== 0)
    throw new ControlPlaneSessionToolError('content is not valid base64');
  return Buffer.from(request.content, 'base64');
}

// Keep a byte order mark: dropped here, an update built from the text would
// silently remove it from the file while its version still matches.
function text(content: Buffer): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
  } catch {
    return undefined;
  }
}

export function createNetworkShareTool(deps: {
  store: Pick<EventStore, 'getSession' | 'getProject' | 'networkShares'>;
  client: NetworkShareClient;
  isSealed?: () => boolean;
  /** Who a call acts for; without it every call acts as the single operator. */
  actor?: (input: {
    projectId: string;
    sessionId: string;
    turnId: string;
  }) => Promise<NetworkShareActor>;
  /** Logs one change without its content or credentials. */
  logWrite?: (entry: {
    projectId: string;
    sessionId: string;
    /** The person the change was made for, when there is one. */
    userId?: string;
    folderId: string;
    path: string;
    /** Where a rename or move put the item. */
    toFolderId?: string;
    toPath?: string;
    action: NetworkShareLogAction;
    bytes: number;
    /** Set when the change failed; it may still have altered the share. */
    outcome?: 'failed';
  }) => void;
}) {
  const actorOf = async (input: Input): Promise<NetworkShareActor> =>
    (await deps.actor?.(input)) ?? { kind: 'operator' };
  const levelsFor = async (input: Input): Promise<NetworkShareLevelOf> =>
    networkShareLevels(deps.store, input.projectId, await actorOf(input));
  const operations = createNetworkShareOperations(deps);
  const transfers = createNetworkShareTransfers();
  const transferOwner = async (input: Input) =>
    JSON.stringify([input.projectId, input.sessionId, await actorOf(input)]);

  const resolve = async (input: Input): Promise<Resolved> => {
    const parsed = networkShareRequestSchema.safeParse(input.request);
    if (!parsed.success) throw new ControlPlaneSessionToolError('invalid network share request');
    const request = parsed.data;
    const session = await deps.store.getSession(input.sessionId);
    if (session?.projectId !== input.projectId)
      throw new ControlPlaneSessionAuthorityError('session project changed');
    if (
      request.action === 'folders' ||
      request.action === 'transfer_status' ||
      request.action === 'transfer_cancel'
    )
      return { request };
    let item: ResolvedNetworkShareItem;
    try {
      item = await operations.resolve(input.projectId, () => levelsFor(input), request);
    } catch (error) {
      throw toolError(error);
    }
    // File deletion requires a version. Recursive folder deletion snapshots its own inventory.
    if (
      request.action === 'delete' &&
      (request.kind === 'file') !== (request.expectedVersion !== undefined)
    )
      throw new ControlPlaneSessionToolError(
        request.kind === 'file'
          ? 'Deleting a file needs expectedVersion from your latest stat or read of it.'
          : 'A folder has no version; leave out expectedVersion.',
      );
    if (request.action === 'delete' && request.kind === 'file' && request.recursive === true)
      throw new ControlPlaneSessionToolError('Recursive deletion requires kind: folder.');
    return { request, ...item };
  };

  const run = async <T>(
    input: Input,
    need: 'read' | 'write',
    folder: ProjectNetworkShareFolderRecord,
    work: (target: SmbTarget) => Promise<T>,
    /** Further grants the call relies on, such as a move's destination. */
    others: readonly ProjectNetworkShareFolderRecord[] = [],
  ): Promise<T> => {
    try {
      return await operations.run(() => levelsFor(input), need, folder, work, others);
    } catch (error) {
      if (error instanceof NetworkShareError) throw new ControlPlaneSessionToolError(error.message);
      throw toolError(error);
    }
  };

  const tool = {
    /** Refuses before any approval card: wrong project, no grant, path outside it, read-only. */
    async authorize(input: Input): Promise<void> {
      await resolve(input);
    },

    /** Reads and creating new things run under the grant; changing what exists asks the user. */
    async standing(input: Input): Promise<boolean> {
      const { request } = await resolve(input);
      return !networkShareNeedsApproval(request);
    },

    /** What an approval card binds to: the grants as the user saw them. */
    async snapshot(input: Input): Promise<string | undefined> {
      const resolved = await resolve(input);
      const { request, folder, sharePath } = resolved;
      if (!networkShareNeedsApproval(request) || !folder || sharePath === undefined)
        return undefined;
      let tree;
      if (request.action === 'delete' && request.recursive === true) {
        const inspect = deps.client.inspectDeleteTree?.bind(deps.client);
        if (!inspect)
          throw new ControlPlaneSessionToolError(
            'Recursive network share deletion is unavailable.',
          );
        tree = await run(input, 'write', folder, (target) =>
          inspect(
            target,
            sharePath,
            projectTransportSignal(
              input.signal
                ? AbortSignal.any([input.signal, AbortSignal.timeout(90_000)])
                : AbortSignal.timeout(90_000),
            ),
          ),
        );
      }
      if (
        request.action === 'delete' &&
        request.kind === 'file' &&
        isNetworkShareMetadataVersion(request.expectedVersion)
      ) {
        const inspect = deps.client.inspectDeleteFile?.bind(deps.client);
        if (!inspect)
          throw new ControlPlaneSessionToolError('Verified file deletion is unavailable.');
        const deadline = AbortSignal.timeout(90_000);
        const signal = projectTransportSignal(
          input.signal ? AbortSignal.any([input.signal, deadline]) : deadline,
        );
        const version = request.expectedVersion;
        const file = await run(input, 'write', folder, (target) =>
          inspect(target, sharePath, version, signal),
        );
        return approvalBinding({ ...resolved, folder, sharePath }, undefined, file);
      }
      return approvalBinding({ ...resolved, folder, sharePath }, tree);
    },

    /**
     * What the approval card shows, in words: where the item is, where a rename
     * or move puts it and, for a replace, the new content. Merged into the
     * card's input by the server; agents cannot supply it, as their requests
     * are strict.
     */
    async presentation(
      input: Input,
      authorizationSnapshot?: string,
    ): Promise<{ networkShare: NetworkSharePresentation } | undefined> {
      const resolved = await resolve(input);
      const { request, folder, sharePath, destination } = resolved;
      if (!networkShareNeedsApproval(request) || !folder || sharePath === undefined)
        return undefined;
      const tree =
        request.action === 'delete' && request.recursive === true
          ? approvedTree(authorizationSnapshot)
          : undefined;
      if (
        request.action === 'delete' &&
        request.recursive === true &&
        (!tree ||
          approvalBinding({ ...resolved, folder, sharePath }, tree) !== authorizationSnapshot)
      )
        throw new ControlPlaneSessionAuthorityError(
          'Folder access changed before approval. Ask again.',
        );
      const location = (grant: ProjectNetworkShareFolderRecord, path: string) => [
        grant.connectionLabel,
        ...path.split('/').filter(Boolean),
      ];
      let content: NetworkSharePresentation['content'];
      if (request.action === 'update') {
        const bytes = decode(request);
        const decoded = text(bytes);
        content = {
          bytes: bytes.byteLength,
          // Cut whole characters: half a surrogate pair would end the preview garbled.
          ...(decoded === undefined
            ? {}
            : { preview: firstCharacters(decoded, PREVIEW_CHARACTERS) }),
        };
      }
      return {
        networkShare: {
          action: tree === undefined ? request.action : 'delete_tree',
          kind: 'kind' in request ? request.kind : 'file',
          share: folder.connectionLabel,
          location: location(folder, sharePath),
          ...(destination === undefined
            ? {}
            : { destination: location(destination.folder, destination.sharePath) }),
          ...(tree === undefined
            ? {}
            : {
                recursiveDelete: { files: tree.files, folders: tree.folders, bytes: tree.bytes },
              }),
          ...(content === undefined ? {} : { content }),
        },
      };
    },

    async invoke(
      input: Input & {
        approvedByCard?: boolean;
        authorizationSnapshot?: string;
        /** Set inside a managed job, which has its own deadline and cancellation. */
        managedJob?: boolean;
      },
    ): Promise<unknown> {
      const resolved = await resolve(input);
      const { request, folder, sharePath, destination } = resolved;
      if (request.action === 'transfer_status' || request.action === 'transfer_cancel')
        return transfers.status(
          await transferOwner(input),
          request.transferId,
          request.action === 'transfer_cancel',
        );
      if ((request.action === 'upload' || request.action === 'download') && request.background)
        return transfers.start(await transferOwner(input), input.invocationId, (signal) =>
          tool.invoke({
            ...input,
            signal,
            managedJob: true,
            request: { ...request, background: false },
          }),
        );
      if (request.action === 'folders') {
        const folders = await deps.store.networkShares.projectFolders(input.projectId);
        const levelOf = await levelsFor(input);
        return {
          folders: folders
            .filter((entry) => !entry.stale && networkShareLevelAllows(levelOf(entry), 'read'))
            .map((entry) => ({
              folderId: entry.id,
              name: entry.name,
              location: [entry.connectionLabel, ...entry.path.split('/').filter(Boolean)].join(
                ' › ',
              ),
              access: levelOf(entry),
            })),
        };
      }
      if (!folder || sharePath === undefined)
        throw new ControlPlaneSessionToolError('folder required');
      const tree =
        request.action === 'delete' && request.recursive === true
          ? approvedTree(input.authorizationSnapshot)
          : undefined;
      const file =
        request.action === 'delete' &&
        request.kind === 'file' &&
        isNetworkShareMetadataVersion(request.expectedVersion)
          ? approvedFile(input.authorizationSnapshot)
          : undefined;
      if (networkShareNeedsApproval(request)) {
        // The approval covered these grants; a changed grant needs a new approval.
        const expected = approvalBinding({ ...resolved, folder, sharePath }, tree, file);
        if (input.approvedByCard !== true || input.authorizationSnapshot !== expected)
          throw new ControlPlaneSessionAuthorityError(
            'Folder access changed since the approval. Ask again.',
          );
      }
      if (
        request.action === 'delete' &&
        request.recursive === true &&
        tree &&
        input.managedJob !== true
      ) {
        // Large trees outlast one gateway call. The approval travels with the
        // job, which revalidates it and stays bound to the turn and transport.
        const owner = await transferOwner(input);
        const job = transfers.start(
          owner,
          input.invocationId,
          (signal) =>
            tool.invoke({ ...input, signal, managedJob: true }).catch((error: unknown) => {
              // Keep the reason visible in the job status: re-approve, retry or refused.
              throw toolError(error);
            }),
          'deletion',
        );
        if (job.status !== 'running') return job;
        return transfers.settle(owner, job.transferId, RECURSIVE_DELETE_WAIT_MS, input.signal);
      }
      const relative = (path: string, within = folder) => networkShareRelativeTo(within, path);
      const actor = await actorOf(input);
      const logChange = (action: NetworkShareLogAction, bytes = 0, failed = false) =>
        deps.logWrite?.({
          projectId: input.projectId,
          sessionId: input.sessionId,
          ...(actor.kind === 'user' ? { userId: actor.userId } : {}),
          folderId: folder.id,
          path: sharePath,
          ...(destination === undefined
            ? {}
            : { toFolderId: destination.folder.id, toPath: destination.sharePath }),
          action,
          bytes,
          ...(failed ? { outcome: 'failed' as const } : {}),
        });
      /**
       * Runs a change on the share and logs it either way: a change cut short
       * may still have altered the share, and that is when the log is needed.
       */
      const change = async <T>(
        action: NetworkShareLogAction,
        bytes: number,
        work: () => Promise<T>,
      ): Promise<T> => {
        try {
          const result = await work();
          logChange(action, bytes);
          return result;
        } catch (error) {
          // A refusal before the share was reached changed nothing.
          if (!(error instanceof ControlPlaneSessionAuthorityError)) logChange(action, bytes, true);
          throw error;
        }
      };
      switch (request.action) {
        case 'list': {
          const entries = await run(input, 'read', folder, (target) =>
            deps.client.list(target, sharePath),
          );
          return {
            path: relative(sharePath),
            entries: entries.map((entry) => {
              const path = escapedNetworkSharePath(
                [relative(sharePath), entry.name].filter(Boolean).join('/'),
              );
              return path === undefined ? entry : { ...entry, path };
            }),
          };
        }
        case 'stat': {
          const stat = deps.client.stat?.bind(deps.client);
          if (!stat)
            throw new ControlPlaneSessionToolError('Network share metadata is unavailable.');
          const info = await run(input, 'read', folder, (target) => stat(target, sharePath));
          return { path: relative(sharePath), ...info };
        }
        case 'read': {
          const file = await run(input, 'read', folder, (target) =>
            deps.client.read(target, sharePath),
          );
          const decoded = text(file.content);
          return {
            path: relative(sharePath),
            version: file.version,
            size: file.content.byteLength,
            encoding: decoded === undefined ? 'base64' : 'utf8',
            content: decoded ?? file.content.toString('base64'),
          };
        }
        case 'upload': {
          const session = await deps.store.getSession(input.sessionId);
          if (session?.projectId !== input.projectId)
            throw new ControlPlaneSessionAuthorityError('session project changed');
          const upload = deps.client.upload?.bind(deps.client);
          if (!upload)
            throw new ControlPlaneSessionToolError('Network share uploads are unavailable.');
          const signal = projectTransportSignal(transferSignal(input));
          const size = await uploadFromWorktree(
            session.worktree,
            request.workspacePath,
            (source, bytes, verify) =>
              change('create', bytes, () =>
                run(input, 'write', folder, (target) =>
                  upload(
                    target,
                    sharePath,
                    source,
                    bytes,
                    async () => {
                      await verify();
                      await assertProjectTransportAuthority();
                      const current = await resolve(input);
                      if (current.folder?.revision !== folder.revision)
                        throw new ControlPlaneSessionAuthorityError(
                          'Network share access changed during the upload.',
                        );
                    },
                    signal,
                  ),
                ),
              ),
            signal,
          );
          return { path: relative(sharePath), size };
        }
        case 'download': {
          const session = await deps.store.getSession(input.sessionId);
          if (session?.projectId !== input.projectId)
            throw new ControlPlaneSessionAuthorityError('session project changed');
          const download = deps.client.download?.bind(deps.client);
          if (!download)
            throw new ControlPlaneSessionToolError('Network share downloads are unavailable.');
          const signal = projectTransportSignal(transferSignal(input));
          return downloadToWorktree(
            session.worktree,
            request.workspacePath,
            (local, reserve) =>
              run(input, 'read', folder, (target) =>
                download(target, sharePath, local, signal, reserve),
              ),
            signal,
            async () => {
              const current = await resolve(input);
              if (current.folder?.revision !== folder.revision)
                throw new ControlPlaneSessionAuthorityError(
                  'Network share access changed during the download.',
                );
            },
          );
        }
        case 'create':
        case 'update': {
          const bytes = decode(request);
          const info = await change(request.action, bytes.byteLength, () =>
            run(input, 'write', folder, (target) =>
              request.action === 'create'
                ? deps.client.create(target, sharePath, bytes)
                : deps.client.update(target, sharePath, bytes, request.expectedVersion),
            ),
          );
          return { path: relative(sharePath), version: info.version, size: info.size };
        }
        case 'create_folder': {
          await change('create_folder', 0, () =>
            run(input, 'write', folder, (target) => deps.client.createFolder(target, sharePath)),
          );
          return { path: relative(sharePath), kind: 'folder' };
        }
        case 'rename':
        case 'move': {
          if (!destination) throw new ControlPlaneSessionToolError('destination required');
          await change(request.action, 0, () =>
            run(
              input,
              'write',
              folder,
              (target) =>
                deps.client.rename(target, request.kind, sharePath, destination.sharePath),
              destination.folder === folder ? [] : [destination.folder],
            ),
          );
          return {
            folderId: destination.folder.id,
            path: relative(destination.sharePath, destination.folder),
            kind: request.kind,
          };
        }
        case 'delete': {
          if (request.recursive === true) {
            const remove = deps.client.deleteTree?.bind(deps.client);
            if (!tree || !remove)
              throw new ControlPlaneSessionAuthorityError(
                'Recursive deletion needs a current approval. Ask again.',
              );
            await change('delete', tree.bytes, () =>
              run(input, 'write', folder, (target) =>
                deps.store.networkShares.withGrantPathLock(target, async (shares, lease, check) => {
                  const verifyWriteAccess = async () => {
                    const current = await shares.projectFolder(input.projectId, folder.id);
                    const levelOf = await networkShareLevels(
                      { networkShares: shares },
                      input.projectId,
                      actor,
                    );
                    if (
                      !current ||
                      current.stale ||
                      current.revision !== folder.revision ||
                      !networkShareLevelAllows(levelOf(current), 'write')
                    )
                      throw new ControlPlaneSessionAuthorityError(
                        'Folder access changed. Ask again.',
                      );
                  };
                  await verifyWriteAccess();
                  if (smbAliasFreePrefix(sharePath) !== sharePath)
                    throw new ControlPlaneSessionToolError(
                      'Recursive deletion needs full folder names. Use the names from list instead of short names containing ~.',
                    );
                  const granted = await shares.grantedPaths(folder.connectionId, true);
                  if (granted.some((path) => networkShareGrantMayOverlap(sharePath, path)))
                    throw new ControlPlaneSessionAuthorityError(
                      'The target contains a protected project folder.',
                    );
                  const signal = projectTransportSignal(
                    input.signal ? AbortSignal.any([input.signal, lease]) : lease,
                  );
                  await remove(target, sharePath, tree.digest, signal, async () => {
                    await assertProjectTransportAuthority();
                    await check();
                    await verifyWriteAccess();
                  });
                }),
              ),
            );
            return { path: relative(sharePath), kind: request.kind, deleted: true };
          }
          if (request.kind === 'file' && isNetworkShareMetadataVersion(request.expectedVersion)) {
            const remove = deps.client.deleteVerifiedFile?.bind(deps.client);
            if (!file || !remove)
              throw new ControlPlaneSessionAuthorityError(
                'Verified deletion needs a current approval. Ask again.',
              );
            await change('delete', file.size, () =>
              run(input, 'write', folder, (target) =>
                remove(
                  target,
                  sharePath,
                  file,
                  async () => {
                    await assertProjectTransportAuthority();
                    const current = await resolve(input);
                    if (current.folder?.revision !== folder.revision)
                      throw new ControlPlaneSessionAuthorityError(
                        'Folder access changed. Ask again.',
                      );
                  },
                  projectTransportSignal(input.signal ?? new AbortController().signal),
                ),
              ),
            );
            return { path: relative(sharePath), kind: request.kind, deleted: true };
          }
          await change('delete', 0, () =>
            run(input, 'write', folder, (target) =>
              request.kind === 'file'
                ? deps.client.deleteFile(target, sharePath, request.expectedVersion!)
                : deps.client.deleteFolder(target, sharePath),
            ),
          );
          return { path: relative(sharePath), kind: request.kind, deleted: true };
        }
      }
    },
  };
  return tool;
}

/** A foreground transfer must end even if the NAS hangs; long ones belong in a managed job. */
const FOREGROUND_TRANSFER_MS = 5 * 60_000;

function transferSignal(input: { signal?: AbortSignal | undefined; managedJob?: boolean }) {
  if (input.managedJob === true && input.signal) return input.signal;
  const deadline = AbortSignal.timeout(FOREGROUND_TRANSFER_MS);
  return input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
}

const RECURSIVE_DELETE_WAIT_MS = 45_000;

/**
 * The deepest prefix of a share path that cannot be an SMB 8.3 alias. A
 * component such as `PROJEC~1` may name any sibling, so only its parent is a
 * known location.
 */
function smbAliasFreePrefix(path: string): string {
  const segments = path.split('/');
  const alias = segments.findIndex((segment) => segment.length <= 12 && segment.includes('~'));
  return alias === -1 ? path : segments.slice(0, alias).join('/');
}

/**
 * Whether deleting `target` could remove the folder granted at `grant`. Lexical
 * comparison misses short-name aliases, so a possibly aliased path counts as
 * any location below its alias-free prefix.
 */
export function networkShareGrantMayOverlap(target: string, grant: string): boolean {
  const grantPrefix = smbAliasFreePrefix(grant);
  // Possibly aliased targets are refused before this check.
  if (grantPrefix === grant) return networkSharePathWithin(target, grant);
  return networkSharePathWithin(target, grantPrefix) || networkSharePathWithin(grantPrefix, target);
}

/** The tool as the server wires it: the real SMB client unless a test supplies one. */
export function createServerNetworkShareTool(
  deps: {
    eventStore: Pick<
      EventStore,
      'getSession' | 'getProject' | 'networkShares' | 'runningTurnInitiator'
    >;
    networkShareClient?: NetworkShareClient | undefined;
    secretCipher?: { isSealed(): boolean } | undefined;
    authRegistry?: { isEnabled(): boolean } | undefined;
  },
  log: { info(entry: object, message: string): void },
): ReturnType<typeof createNetworkShareTool> {
  return createNetworkShareTool({
    store: deps.eventStore,
    client: deps.networkShareClient ?? new SmbClient(),
    isSealed: () => deps.secretCipher?.isSealed() === true,
    // An automation's turns carry its sponsor, so it acts with their access.
    actor: async (input) => {
      if (deps.authRegistry?.isEnabled() !== true) return { kind: 'operator' };
      const user = await deps.eventStore.runningTurnInitiator(input.sessionId, input.turnId);
      return user === undefined ? { kind: 'nobody' } : { kind: 'user', userId: user.userId };
    },
    logWrite: (entry) => log.info(entry, 'Agent changed a network share'),
  });
}

// What every way into a project's network share folders checks the same way:
// the agent tool and the people's file routes. A call names a granted folder
// and a path inside it; this resolves both against the project's current
// grant and the caller's own level, and runs the work only while both still
// hold, so a revoked or downgraded folder stops working with the next call.
import {
  InvalidNetworkSharePathError,
  networkSharePathWithin,
  normalizeNetworkSharePath,
  type EventStore,
  type ProjectNetworkShareFolderRecord,
} from '@verity/store';

import { createHash } from 'node:crypto';

import { networkShareLevelAllows, type NetworkShareLevelOf } from './network-share-access.js';
import {
  decodeNetworkSharePath,
  networkShareIsMutation,
  type NetworkShareRequest,
} from './network-share-request.js';
import { withNetworkShareTarget } from './network-share-routes.js';
import { NetworkShareError, type NetworkShareClient, type SmbTarget } from './network-share-smb.js';

/** Omit that keeps a union's members apart. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** What a call does to which item: a request without the content it carries. */
export type NetworkShareItemRequest = DistributiveOmit<
  Exclude<NetworkShareRequest, { action: 'folders' | 'transfer_status' | 'transfer_cancel' }>,
  'content' | 'encoding'
>;

/**
 * Why a call is refused before the share is reached. `invalid` is a request
 * that cannot work as asked; every other code is a matter of access.
 */
export type NetworkShareRefusalCode =
  'invalid' | 'unavailable' | 'read_only' | 'outside' | 'protected' | 'changed';

export class NetworkShareRefusal extends Error {
  constructor(
    readonly code: NetworkShareRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = 'NetworkShareRefusal';
  }
}

export interface ResolvedNetworkShareItem {
  folder: ProjectNetworkShareFolderRecord;
  /** The path on the share: the granted folder joined with the request's path. */
  sharePath: string;
  /** Where a rename or move puts the item, and the grant that covers it. */
  destination?: { folder: ProjectNetworkShareFolderRecord; sharePath: string };
}

const READ_ONLY =
  'You may only read this folder. A project administrator can give you Read & write in the folder settings.';
const NOT_AVAILABLE =
  'This folder is not available to you (anymore). Call folders for the current list.';

/** A path relative to a granted folder, normalized; an unusable one is an invalid request. */
function networkShareRelativePath(path: string, escaped = false): string {
  try {
    return normalizeNetworkSharePath(escaped ? decodeNetworkSharePath(path) : path);
  } catch (error) {
    if (error instanceof URIError)
      throw new NetworkShareRefusal(
        'invalid',
        'Copy the escaped path exactly as returned by list.',
      );
    if (error instanceof InvalidNetworkSharePathError)
      throw new NetworkShareRefusal('invalid', error.message);
    throw error;
  }
}

/** `sharePath` as a path inside `folder`, the form callers name items in. */
export function networkShareRelativeTo(
  folder: Pick<ProjectNetworkShareFolderRecord, 'path'>,
  sharePath: string,
): string {
  return sharePath.slice(folder.path.length).replace(/^\//, '');
}

/** How long saved sign-in details are left alone after the NAS refused them. */
export const SIGN_IN_PAUSE_MS = 5 * 60_000;

// A NAS counts failed sign-ins and may block the server's address after a few.
// Once the saved details are refused, every caller — agents and people alike —
// stops retrying them for a while; new details from an administrator form a
// new key at once. Shared by every instance below, as the NAS counts them all.
const refusedSignIns = new Map<string, number>();

export function createNetworkShareOperations(deps: {
  store: Pick<EventStore, 'networkShares'>;
  client: NetworkShareClient;
  isSealed?: () => boolean;
}) {
  /**
   * The folder and paths `request` addresses, once the project still grants
   * the folder, the caller's level allows the action and every path stays
   * inside its granted folder.
   */
  const resolve = async (
    projectId: string,
    levelsFor: () => Promise<NetworkShareLevelOf>,
    request: NetworkShareItemRequest,
  ): Promise<ResolvedNetworkShareItem> => {
    const folder = await deps.store.networkShares.projectFolder(projectId, request.folderId);
    if (!folder || folder.stale)
      throw new NetworkShareRefusal(
        'unavailable',
        'This folder is not shared with the project (anymore). Call folders for the current list.',
      );
    const levelOf = await levelsFor();
    if (!networkShareLevelAllows(levelOf(folder), 'read'))
      throw new NetworkShareRefusal('unavailable', NOT_AVAILABLE);
    const relative = networkShareRelativePath(request.path ?? '', true);
    const sharePath = [folder.path, relative].filter(Boolean).join('/');
    // Normalization already refuses `..`; this keeps the boundary explicit.
    if (!networkSharePathWithin(folder.path, sharePath))
      throw new NetworkShareRefusal('outside', 'The path leaves the shared folder.');
    if (
      (request.action === 'stat' ||
        request.action === 'read' ||
        request.action === 'download' ||
        networkShareIsMutation(request)) &&
      relative === ''
    )
      throw new NetworkShareRefusal(
        'invalid',
        request.action === 'create_folder' || ('kind' in request && request.kind === 'folder')
          ? 'Name a folder inside the granted folder; the granted folder itself cannot be changed.'
          : 'Name a file inside the folder.',
      );
    if (networkShareIsMutation(request) && !networkShareLevelAllows(levelOf(folder), 'write'))
      throw new NetworkShareRefusal('read_only', READ_ONLY);
    let destination: ResolvedNetworkShareItem['destination'];
    if (request.action === 'rename') {
      if (request.newName.includes('/') || request.newName.includes('\\'))
        throw new NetworkShareRefusal(
          'invalid',
          'newName is a name only; use move to change folders.',
        );
      const name = networkShareRelativePath(request.newName);
      if (name === '') throw new NetworkShareRefusal('invalid', 'newName names the item.');
      const parent = sharePath.split('/').slice(0, -1);
      destination = { folder, sharePath: [...parent, name].join('/') };
      // A change of letter case is a rename; the very same name is not.
      if (destination.sharePath === sharePath)
        throw new NetworkShareRefusal('invalid', 'The item already has this name.');
    } else if (request.action === 'move') {
      const target =
        request.toFolderId === undefined || request.toFolderId === folder.id
          ? folder
          : await deps.store.networkShares.projectFolder(projectId, request.toFolderId);
      if (!target || target.stale)
        throw new NetworkShareRefusal(
          'unavailable',
          'The destination folder is not shared with the project (anymore). Call folders for the current list.',
        );
      if (!networkShareLevelAllows(levelOf(target), 'read'))
        throw new NetworkShareRefusal('unavailable', NOT_AVAILABLE);
      if (!networkShareLevelAllows(levelOf(target), 'write'))
        throw new NetworkShareRefusal('read_only', READ_ONLY);
      // A move is one rename on the server; it cannot cross to another share.
      if (target.connectionId !== folder.connectionId)
        throw new NetworkShareRefusal(
          'invalid',
          'Files can only be moved between folders on the same network share.',
        );
      const to = networkShareRelativePath(request.toPath, true);
      if (to === '')
        throw new NetworkShareRefusal('invalid', 'toPath names the new place of the item.');
      destination = { folder: target, sharePath: [target.path, to].filter(Boolean).join('/') };
      if (!networkSharePathWithin(target.path, destination.sharePath))
        throw new NetworkShareRefusal('outside', 'The destination leaves the shared folder.');
      if (networkSharePathWithin(sharePath, destination.sharePath))
        throw new NetworkShareRefusal(
          'invalid',
          sharePath.toLowerCase() === destination.sharePath.toLowerCase()
            ? 'The item is already there.'
            : 'A folder cannot be moved into itself.',
        );
    }
    if (networkShareIsMutation(request)) {
      // Grants are paths. Changing a folder that is or holds one would leave a
      // project without its folder or, worse, point the grant at other files;
      // creating one where a granted folder is missing would fill another
      // project's grant with files the caller chose.
      const granted = await deps.store.networkShares.grantedPaths(folder.connectionId);
      const touched = [sharePath, ...(destination ? [destination.sharePath] : [])];
      if (granted.some((path) => touched.some((item) => networkSharePathWithin(item, path))))
        throw new NetworkShareRefusal(
          'protected',
          'This path is, or contains, a folder shared with a project, so it cannot be created, renamed, moved or deleted here.',
        );
    }
    return { folder, sharePath, ...(destination === undefined ? {} : { destination }) };
  };

  const signInKey = (connectionId: string, target: SmbTarget) =>
    createHash('sha256')
      .update(connectionId)
      .update('\0')
      .update(`${target.host}:${target.port ?? ''}/${target.share}`)
      .update('\0')
      .update(target.username)
      .update('\0')
      .update(target.password)
      .digest('hex');
  const signIn = async <T>(
    connectionId: string,
    target: SmbTarget,
    work: (target: SmbTarget) => Promise<T>,
  ): Promise<T> => {
    const key = signInKey(connectionId, target);
    // Paused details that were replaced are never asked about again; drop them once expired.
    for (const [refused, at] of refusedSignIns)
      if (Date.now() - at >= SIGN_IN_PAUSE_MS) refusedSignIns.delete(refused);
    const refusedAt = refusedSignIns.get(key);
    if (refusedAt !== undefined && Date.now() - refusedAt < SIGN_IN_PAUSE_MS)
      throw new NetworkShareError('sign_in_failed');
    refusedSignIns.delete(key);
    try {
      return await work(target);
    } catch (error) {
      if (error instanceof NetworkShareError && error.code === 'sign_in_failed')
        refusedSignIns.set(key, Date.now());
      throw error;
    }
  };

  /**
   * Runs `work` against the folder's share while the grant is still the one
   * the call was resolved against and the caller's level still allows `need`.
   * Share failures surface as {@link NetworkShareError}.
   */
  const run = async <T>(
    levelsFor: () => Promise<NetworkShareLevelOf>,
    need: 'read' | 'write',
    folder: ProjectNetworkShareFolderRecord,
    work: (target: SmbTarget) => Promise<T>,
    /** Further grants the call relies on, such as a move's destination. */
    others: readonly ProjectNetworkShareFolderRecord[] = [],
  ): Promise<T> => {
    const result = await withNetworkShareTarget<{ value: T } | undefined>(
      deps,
      folder.connectionId,
      async (target) => {
        // The grant was made for one server and share; never follow a changed target.
        const current = await deps.store.networkShares.projectFolder(folder.projectId, folder.id);
        // The grant must still be the one this call was authorized against; a
        // downgrade between authorization and this point must stop a write.
        if (!current || current.stale || current.revision !== folder.revision) return undefined;
        const currentOthers: ProjectNetworkShareFolderRecord[] = [];
        for (const other of others) {
          const now = await deps.store.networkShares.projectFolder(other.projectId, other.id);
          if (!now || now.stale || now.revision !== other.revision) return undefined;
          currentOthers.push(now);
        }
        // The person's own standing is read again: losing Edit, management or
        // the account itself ends their access without touching the folder.
        const levelOf = await levelsFor();
        if (
          ![current, ...currentOthers].every((grant) =>
            networkShareLevelAllows(levelOf(grant), need),
          )
        )
          return undefined;
        return { value: await signIn(folder.connectionId, target, work) };
      },
    );
    if (result === undefined)
      throw new NetworkShareRefusal(
        'changed',
        'This folder is no longer available to you, or your access to it changed.',
      );
    return result.value;
  };

  return { resolve, run };
}

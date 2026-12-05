import type { PublicPreviewShareRecord, PublicPreviewShareState } from '@verity/store';

export interface CreatePreviewShareInput {
  requestedBy?: string;
  managedInstanceId?: string | undefined;
  projectId?: string;
  sessionId?: string;
  devServerId?: string;
  staticPath?: string;
  /** A port something in the session's worktree listens on; requires `sessionId`. */
  targetPort?: number;
  pin: string;
  ttlSeconds: number;
}

export interface PublicPreviewShare {
  managedInstanceId: string | null;
  pinLocked?: boolean;
  id: string;
  projectId: string;
  devServerId: string | null;
  targetKind: 'dev-server' | 'static-folder';
  targetPort: number | null;
  staticPath: string | null;
  sessionId: string | null;
  state: PublicPreviewShareState;
  publicOrigin: string | null;
  pin: string;
  expiresAt: Date;
  revokedAt: Date | null;
  failure: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The API shape of a stored share; only shares with a PIN are listed. */
export function publicShare(record: PublicPreviewShareRecord): PublicPreviewShare {
  return {
    id: record.id,
    projectId: record.projectId,
    devServerId: record.devServerId,
    managedInstanceId: record.managedInstanceId ?? null,
    targetKind: record.targetKind ?? 'dev-server',
    targetPort: record.targetPort,
    staticPath: record.staticPath ?? null,
    sessionId: record.sessionId ?? null,
    state: record.state,
    publicOrigin: record.publicOrigin,
    pin: record.pin!,
    pinLocked: record.pinLocked ?? false,
    expiresAt: record.expiresAt,
    revokedAt: record.revokedAt,
    failure: record.failure,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

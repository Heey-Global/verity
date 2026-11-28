import type {
  GoogleWorkspaceStore,
  GoogleWorkspaceFileKind,
  SessionWorkspaceFileRecord,
  SessionSlideDeckRecord,
  GoogleSlideImageCleanupRecord,
} from './google-workspace.js';

/** Legacy entry points retain virtual dispatch through the public workspace methods. */
export abstract class GoogleWorkspaceCompatibility {
  protected abstract readonly googleWorkspace: Pick<
    GoogleWorkspaceStore,
    | 'claimGoogleSlideInvocation'
    | 'clearSessionSlideDeck'
    | 'clearSessionWorkspaceFile'
    | 'completeGoogleSlideImageCleanup'
    | 'completeGoogleSlideInvocation'
    | 'createGoogleSlideImageCleanup'
    | 'failGoogleSlideImageCleanup'
    | 'getCompletedGoogleWorkspaceInvocation'
    | 'getSessionWorkspaceFile'
    | 'listGoogleSlideImageCleanups'
    | 'listRecentGoogleSlideDeckFileIds'
    | 'listRecentGoogleWorkspaceFileIds'
    | 'markGoogleSlideImageCleanupReady'
    | 'pruneGoogleSlideInvocations'
    | 'setGoogleSlideImageCleanupPermission'
    | 'setSessionWorkspaceFile'
    | 'updateSessionWorkspaceRevision'
  >;

  async getSessionWorkspaceFile(
    sessionId: string,
  ): Promise<SessionWorkspaceFileRecord | undefined> {
    return this.googleWorkspace.getSessionWorkspaceFile(sessionId);
  }

  async getSessionSlideDeck(sessionId: string): Promise<SessionSlideDeckRecord | undefined> {
    const file = await this.getSessionWorkspaceFile(sessionId);
    return file?.kind === 'slides' ? file : undefined;
  }

  async setSessionWorkspaceFile(input: {
    accountId?: string | null;
    folderLinkId?: string | null;
    sessionId: string;
    kind: GoogleWorkspaceFileKind;
    fileId: string;
    name: string;
    webViewLink: string;
    revisionId?: string | null;
  }): Promise<SessionWorkspaceFileRecord> {
    return this.googleWorkspace.setSessionWorkspaceFile(input);
  }

  async setSessionSlideDeck(
    input: Omit<Parameters<GoogleWorkspaceCompatibility['setSessionWorkspaceFile']>[0], 'kind'>,
  ): Promise<SessionSlideDeckRecord> {
    return this.setSessionWorkspaceFile({ ...input, kind: 'slides' });
  }

  async clearSessionWorkspaceFile(sessionId: string): Promise<void> {
    return this.googleWorkspace.clearSessionWorkspaceFile(sessionId);
  }

  async clearSessionSlideDeck(sessionId: string): Promise<void> {
    return this.googleWorkspace.clearSessionSlideDeck(sessionId);
  }

  /** Persist an observed revision only while the same deck is still assigned.
   * A clear or replacement racing an API call must never be undone by its stale response. */
  async updateSessionWorkspaceRevision(
    sessionId: string,
    assignmentId: string,
    revisionId: string,
  ): Promise<boolean> {
    return this.googleWorkspace.updateSessionWorkspaceRevision(sessionId, assignmentId, revisionId);
  }

  async updateSessionSlideDeckRevision(
    sessionId: string,
    assignmentId: string,
    revisionId: string,
  ): Promise<boolean> {
    return this.updateSessionWorkspaceRevision(sessionId, assignmentId, revisionId);
  }

  async listRecentGoogleWorkspaceFileIds(limit?: number, accountId?: string): Promise<string[]> {
    return this.googleWorkspace.listRecentGoogleWorkspaceFileIds(limit, accountId);
  }

  async listRecentGoogleSlideDeckFileIds(limit?: number, accountId?: string): Promise<string[]> {
    return this.googleWorkspace.listRecentGoogleSlideDeckFileIds(limit, accountId);
  }

  async createGoogleSlideImageCleanup(input: {
    accountId?: string | null;
    id: string;
    sessionId: string;
    fileId: string;
  }): Promise<void> {
    return this.googleWorkspace.createGoogleSlideImageCleanup(input);
  }

  async setGoogleSlideImageCleanupPermission(id: string, permissionId: string): Promise<void> {
    return this.googleWorkspace.setGoogleSlideImageCleanupPermission(id, permissionId);
  }

  async markGoogleSlideImageCleanupReady(id: string): Promise<void> {
    return this.googleWorkspace.markGoogleSlideImageCleanupReady(id);
  }

  async failGoogleSlideImageCleanup(id: string, error: string): Promise<void> {
    return this.googleWorkspace.failGoogleSlideImageCleanup(id, error);
  }

  async completeGoogleSlideImageCleanup(id: string): Promise<void> {
    return this.googleWorkspace.completeGoogleSlideImageCleanup(id);
  }

  async listGoogleSlideImageCleanups(limit?: number): Promise<GoogleSlideImageCleanupRecord[]> {
    return this.googleWorkspace.listGoogleSlideImageCleanups(limit);
  }

  async claimGoogleSlideInvocation(input: {
    invocationId: string;
    sessionId: string;
    turnId: string;
  }): Promise<{ status: 'claimed' | 'pending' } | { status: 'completed'; result: unknown }> {
    return this.googleWorkspace.claimGoogleSlideInvocation(input);
  }

  async completeGoogleSlideInvocation(invocationId: string, result: unknown): Promise<void> {
    return this.googleWorkspace.completeGoogleSlideInvocation(invocationId, result);
  }

  async claimGoogleWorkspaceInvocation(
    input: Parameters<GoogleWorkspaceCompatibility['claimGoogleSlideInvocation']>[0],
  ): ReturnType<GoogleWorkspaceCompatibility['claimGoogleSlideInvocation']> {
    return this.claimGoogleSlideInvocation(input);
  }

  async getCompletedGoogleWorkspaceInvocation(input: {
    invocationId: string;
    sessionId: string;
    turnId: string;
  }): Promise<{ result: unknown } | undefined> {
    return this.googleWorkspace.getCompletedGoogleWorkspaceInvocation(input);
  }

  async completeGoogleWorkspaceInvocation(invocationId: string, result: unknown): Promise<void> {
    await this.completeGoogleSlideInvocation(invocationId, result);
  }

  async pruneGoogleSlideInvocations(olderThan: Date): Promise<void> {
    return this.googleWorkspace.pruneGoogleSlideInvocations(olderThan);
  }
}

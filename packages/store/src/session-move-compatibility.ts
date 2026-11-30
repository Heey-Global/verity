import { EventWriteCompatibility } from './event-write-compatibility.js';
import type { SessionMoveStore } from './session-moves.js';
import type { SessionBackendStateRecord } from './session-backend-state.js';

/** Legacy session move entry points remain overridable. */
export abstract class SessionMoveCompatibility extends EventWriteCompatibility {
  abstract readonly sessionMoves: Pick<
    SessionMoveStore,
    | 'listPreparedSessionMoves'
    | 'listMovePreviewRestarts'
    | 'setMovePreviewRestart'
    | 'getSessionMove'
    | 'getSessionMoveNotice'
    | 'prepareSessionMove'
    | 'commit'
    | 'replaceLocalSessionWorkspace'
    | 'setSessionProject'
  >;
  abstract getSessionBackendStates(sessionId: string): Promise<SessionBackendStateRecord[]>;

  async listPreparedSessionMoves() {
    return this.sessionMoves.listPreparedSessionMoves();
  }

  async listMovePreviewRestarts() {
    return this.sessionMoves.listMovePreviewRestarts();
  }

  async setMovePreviewRestart(
    sessionId: string,
    operationId: string,
    serverIds: string[] | null,
  ): Promise<void> {
    return this.sessionMoves.setMovePreviewRestart(sessionId, operationId, serverIds);
  }

  async getSessionMove(sessionId: string, operationId: string) {
    return this.sessionMoves.getSessionMove(sessionId, operationId);
  }

  async getSessionMoveNotice(sessionId: string): Promise<string | undefined> {
    return this.sessionMoves.getSessionMoveNotice(sessionId);
  }

  /** Reserve a destination before touching disk, so an interrupted preparation remains identifiable. */
  async prepareSessionMove(input: {
    sessionId: string;
    operationId: string;
    sourceProjectId: string;
    sourceWorktree: string;
    targetProjectId: string;
    targetWorktree: string;
    branch: string;
    onCommits: string;
  }): Promise<void> {
    return this.sessionMoves.prepareSessionMove(input, (sessionId) =>
      this.getSessionBackendStates(sessionId),
    );
  }

  async commitSessionMove(
    sessionId: string,
    operationId: string,
    notice: string,
    resultJson: string,
  ): Promise<void> {
    await this.sessionMoves.commit(sessionId, operationId, notice, resultJson);
  }

  /** Replace a legacy local Git workspace after its verified filesystem migration. */
  async replaceLocalSessionWorkspace(
    sessionId: string,
    projectId: string,
    previous: string,
    next: string,
    note: string,
  ): Promise<void> {
    return this.sessionMoves.replaceLocalSessionWorkspace(
      sessionId,
      projectId,
      previous,
      next,
      note,
    );
  }

  /**
   * Set (or clear, with `null`) a session's project binding. Returns `true` if a
   * row matched (`UPDATE` affected a row), `false` if the session id is unknown.
   * Pure metadata: never touches the durable event log. Used by the
   * provisioning+dispatch paths (slice 3) to attach a session to its project when
   * `POST /sessions` triggers auto-provisioning.
   *
   * The non-null case can throw a Postgres FK-violation error if `projectId`
   * refers to a project row that no longer exists (race with a concurrent
   * `deleteProject` in slice 3, or a buggy caller) — the boolean return only
   * signals session-unknown, NOT project-unknown. Callers MUST handle the throw
   * separately; the typical response is to surface it as a 4xx (or retry with
   * the project re-resolved via GitHub sync).
   */
  async setSessionProject(sessionId: string, projectId: string | null): Promise<boolean> {
    return this.sessionMoves.setSessionProject(sessionId, projectId);
  }
}

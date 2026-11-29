import { GoogleWorkspaceCompatibility } from './google-workspace-compatibility.js';
import type { SessionRecord } from './session-rows.js';
import type {
  SessionAutomationStore,
  SessionAutomationInput,
  SessionAutomationOutcome,
  SessionAutomationRecord,
  SessionAutomationStatus,
} from './session-automations.js';

/** Legacy automation entry points remain regular, overridable prototype methods. */
export abstract class SessionAutomationCompatibility extends GoogleWorkspaceCompatibility {
  protected abstract readonly sessionAutomations: Pick<
    SessionAutomationStore,
    | 'markSessionAutomation'
    | 'hasSessionAutomationMarker'
    | 'deleteSessionAutomationMarker'
    | 'setSessionAutomation'
    | 'getSessionAutomation'
    | 'setSessionAutomationStatus'
    | 'deleteSessionAutomation'
    | 'listSessionAutomationStatuses'
    | 'listDueSessionAutomations'
    | 'nextSessionAutomationDueAt'
    | 'claimSessionAutomationRun'
    | 'recordSessionAutomationOutcome'
  >;
  /**
   * Record that a server-authored automation already fired for this session. Returns
   * `true` only for the first caller that inserts the marker; concurrent/repeated
   * attempts for the same `(session, marker)` return `false`.
   */
  async markSessionAutomation(sessionId: string, marker: string): Promise<boolean> {
    return this.sessionAutomations.markSessionAutomation(sessionId, marker);
  }

  async hasSessionAutomationMarker(sessionId: string, marker: string): Promise<boolean> {
    return this.sessionAutomations.hasSessionAutomationMarker(sessionId, marker);
  }

  async deleteSessionAutomationMarker(sessionId: string, marker: string): Promise<boolean> {
    return this.sessionAutomations.deleteSessionAutomationMarker(sessionId, marker);
  }

  async setSessionAutomation(
    input: SessionAutomationInput,
    now?: Date,
    checkedWorkspace?: Pick<SessionRecord, 'projectId' | 'worktree'>,
  ): Promise<SessionAutomationRecord> {
    return this.sessionAutomations.setSessionAutomation(input, now, checkedWorkspace);
  }

  async getSessionAutomation(sessionId: string): Promise<SessionAutomationRecord | undefined> {
    return this.sessionAutomations.getSessionAutomation(sessionId);
  }

  async setSessionAutomationStatus(
    sessionId: string,
    status: SessionAutomationStatus,
    now?: Date,
  ): Promise<SessionAutomationRecord | undefined> {
    return this.sessionAutomations.setSessionAutomationStatus(sessionId, status, now);
  }

  async deleteSessionAutomation(sessionId: string): Promise<boolean> {
    return this.sessionAutomations.deleteSessionAutomation(sessionId);
  }

  async listSessionAutomationStatuses(
    sessionIds: readonly string[],
  ): Promise<Map<string, SessionAutomationStatus>> {
    return this.sessionAutomations.listSessionAutomationStatuses(sessionIds);
  }

  async listDueSessionAutomations(now: Date): Promise<SessionAutomationRecord[]> {
    return this.sessionAutomations.listDueSessionAutomations(now);
  }

  async nextSessionAutomationDueAt(): Promise<Date | null> {
    return this.sessionAutomations.nextSessionAutomationDueAt();
  }

  async claimSessionAutomationRun(id: string, ranAt: Date, nextRunAt: Date): Promise<boolean> {
    return this.sessionAutomations.claimSessionAutomationRun(id, ranAt, nextRunAt);
  }

  async recordSessionAutomationOutcome(
    id: string,
    result: { outcome: SessionAutomationOutcome; detail: string | null },
  ): Promise<void> {
    return this.sessionAutomations.recordSessionAutomationOutcome(id, result);
  }
}

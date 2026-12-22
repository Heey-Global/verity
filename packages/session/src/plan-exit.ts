import {
  BUILD_MOCKUPS_DISPLAY,
  IMPLEMENT_PLAN_DISPLAY,
  IMPLEMENT_PLAN_PROMPT,
} from '@verity/events';
import type { PermissionDecision, PermissionRequest } from '@verity/adapter-claude';

// Only the turn preceding a committed implementation may have a redundant native
// mode picker. Refuse it so the queued turn starts with Verity’s own permissions.
export class PlanExit {
  private readonly superseded = new WeakMap<object, string>();
  constructor(
    private readonly queuedById: (session: string, id: string) => boolean,
    private readonly deny: (
      sessionId: string,
      id: string,
      decision: PermissionDecision,
    ) => Promise<boolean>,
  ) {}
  recover(
    sessionId: string,
    queue:
      readonly { id?: string; prompt: string; displayPrompt?: string | undefined }[] | undefined,
    turn: object | undefined,
    requests?: Map<string, PermissionRequest>,
  ) {
    if (!turn || this.superseded.has(turn)) return;
    const row = queue?.find(
      (item) =>
        // A plan with mockups is accepted as "Build mockups"; that turn ends planning too.
        (item.displayPrompt === IMPLEMENT_PLAN_DISPLAY ||
          item.displayPrompt === BUILD_MOCKUPS_DISPLAY) &&
        item.prompt.startsWith(IMPLEMENT_PLAN_PROMPT),
    );
    if (row?.id) this.queued(sessionId, turn, row.id, requests);
  }
  queued(sessionId: string, turn: object, id: string, requests?: Map<string, PermissionRequest>) {
    this.superseded.set(turn, id);
    for (const request of requests?.values() ?? []) this.pending(sessionId, turn, request);
  }
  pending(sessionId: string, turn: object | undefined, request: PermissionRequest) {
    if (request.toolName !== 'ExitPlanMode' || !turn) return;
    const id = this.superseded.get(turn);
    if (!id || !this.queuedById(sessionId, id)) return;
    void this.deny(sessionId, request.toolUseId, {
      behavior: 'deny',
      message: 'Verity has queued the approved plan. Finish this turn without implementing it.',
    }).catch(() => {
      // A concurrent decision or transport failure leaves the normal permission flow in control.
    });
  }
}

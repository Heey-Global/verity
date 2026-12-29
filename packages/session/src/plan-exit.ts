import {
  BUILD_MOCKUPS_DISPLAY,
  IMPLEMENT_PLAN_DISPLAY,
  IMPLEMENT_PLAN_PROMPT,
} from '@verity/events';
import type { PermissionDecision, PermissionRequest } from '@verity/adapter-claude';

// Verity's plan card owns the decision on a plan, so a native mode picker is redundant
// in two cases: Verity planning is active (it can start mid-turn, after the turn's own
// permission posture was fixed), and in the turn preceding a committed implementation.
// Refuse it there: left open, it asks the same question twice and holds the turn, so a
// reply that should change the plan waits behind it.
export class PlanExit {
  private readonly superseded = new WeakMap<object, string>();
  constructor(
    private readonly queuedById: (session: string, id: string) => boolean,
    private readonly deny: (
      sessionId: string,
      id: string,
      decision: PermissionDecision,
    ) => Promise<boolean>,
    private readonly planningActive: (sessionId: string) => Promise<boolean>,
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
    else for (const request of requests?.values() ?? []) this.pending(sessionId, turn, request);
  }
  queued(sessionId: string, turn: object, id: string, requests?: Map<string, PermissionRequest>) {
    this.superseded.set(turn, id);
    for (const request of requests?.values() ?? []) this.pending(sessionId, turn, request);
  }
  pending(sessionId: string, turn: object | undefined, request: PermissionRequest) {
    if (request.toolName !== 'ExitPlanMode' || !turn) return;
    const id = this.superseded.get(turn);
    if (id && this.queuedById(sessionId, id)) {
      this.refuse(
        sessionId,
        request,
        'Verity has queued the approved plan. Finish this turn without implementing it.',
      );
      return;
    }
    void this.planningActive(sessionId).then(
      (active) => {
        if (active)
          this.refuse(
            sessionId,
            request,
            'Verity planning mode is active. Submit the plan with verity_planning_present, then end this turn; the user decides on the plan card.',
          );
      },
      () => {
        // Unknown planning state: the prompt stays for the user to answer.
      },
    );
  }
  private refuse(sessionId: string, request: PermissionRequest, message: string) {
    void this.deny(sessionId, request.toolUseId, { behavior: 'deny', message }).catch(() => {
      // A concurrent decision or transport failure leaves the normal permission flow in control.
    });
  }
}

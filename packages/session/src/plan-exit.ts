import type { PermissionDecision, PermissionRequest } from '@verity/adapter-claude';

// Only the turn preceding a committed implementation may have a redundant native
// mode picker. Refuse it so the queued turn starts with Verity’s own permissions.
export class PlanExit {
  private readonly superseded = new WeakSet<object>();
  constructor(
    private readonly deny: (
      sessionId: string,
      id: string,
      decision: PermissionDecision,
    ) => Promise<boolean>,
  ) {}
  queued(sessionId: string, turn: object, requests?: Map<string, PermissionRequest>) {
    this.superseded.add(turn);
    for (const request of requests?.values() ?? []) this.pending(sessionId, turn, request);
  }
  pending(sessionId: string, turn: object | undefined, request: PermissionRequest) {
    if (request.toolName !== 'ExitPlanMode' || !turn || !this.superseded.has(turn)) return;
    void this.deny(sessionId, request.toolUseId, {
      behavior: 'deny',
      message: 'Verity has queued the approved plan. Finish this turn without implementing it.',
    }).catch(() => {
      // A concurrent decision or transport failure leaves the normal permission flow in control.
    });
  }
}

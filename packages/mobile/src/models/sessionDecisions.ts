// How the session model compares mockup reviews and words refused plan and
// mockup decisions.
import { VerityApiError, type MockupReview } from '../api.js';

/** The server answers with the stored review; compare what the bar shows. */
export function sameMockupReview(
  a: MockupReview | undefined,
  b: MockupReview | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.state === b.state &&
    a.revision === b.revision &&
    a.screens.length === b.screens.length &&
    a.screens.every((screen, index) => {
      const other = b.screens[index]!;
      return (
        screen.name === other.name &&
        screen.attachment === other.attachment &&
        screen.verdict === other.verdict
      );
    })
  );
}

export function mockupDecisionError(error: unknown): string {
  if (!(error instanceof VerityApiError)) return 'Could not save your review. Try again.';
  if (error.status === 409 && error.code === 'stale')
    return 'The mockups were updated. Please review the current ones.';
  if (error.status === 409 && error.code === 'notPending')
    return 'These mockups are no longer waiting for review.';
  return error.message;
}

/** What the card says when ending planning failed. A 409 with a code this
 *  build does not know shows the server's own text, so a newer refusal is not
 *  mistaken for planning having ended. */
export function planningDecisionError(error: unknown): string {
  if (!(error instanceof VerityApiError) || error.status !== 409)
    return 'Could not end planning. Try again.';
  switch (error.code) {
    case 'stalePlan':
      return 'The plan was updated. Please review it again.';
    case 'openDecisions':
      return 'Answer the open decisions first; the plan will be revised.';
    case undefined:
    case 'notPlanning':
      return 'Planning already ended.';
    default:
      return error.message;
  }
}

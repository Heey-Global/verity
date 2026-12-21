import type {
  CodeReview,
  CodeReviewFinding,
  CodeReviewSecretFinding,
  CodeReviewState,
} from '@verity/store';
import type { ReviewExportResult, ReviewWorkerResult } from './review-containers.js';

/** A branch gets this many rounds; after that a person decides. */
export const ROUND_LIMIT = 3;

/** Below Linux's 128 KiB limit for one environment string, with room to spare. */
const PRIOR_LIMIT = 64 * 1024;

export interface ReviewOutcome {
  state: Exclude<CodeReviewState, 'running' | 'overridden'>;
  findings: CodeReviewFinding[];
  secretFindings: CodeReviewSecretFinding[];
  model: string | null;
  error: string | null;
}

const BLOCKING = new Set(['BLOCKER', 'HIGH']);

/** Findings with ids unique within the review: a model may repeat or omit them. */
function withIds(findings: ReviewWorkerResult & { ok: true }, round: number): CodeReviewFinding[] {
  const seen = new Set<string>();
  return findings.findings.map((finding, index) => {
    // Bounded so the triage that names it fits the route's limit.
    // An id the model did not give is this round's own, so it can never match a
    // finding of an earlier round and turn an unrelated one into a dispute.
    let id = (finding.id ?? `R${String(round)}-${String(index + 1)}`).slice(0, 64);
    // Unique within the review; the base is short enough for the suffixes to fit.
    while (seen.has(id)) id = `${id}-${String(index + 1)}`;
    seen.add(id);
    return {
      id,
      severity: finding.severity,
      text: finding.text,
      ...(finding.file === undefined ? {} : { file: finding.file }),
      ...(finding.line === undefined ? {} : { line: finding.line }),
    };
  });
}

/**
 * The state a finished review reaches (docs/code-review-receipts.md, Rounds):
 * passed without an open BLOCKER or HIGH; disputed when the reviewer raises a
 * BLOCKER or HIGH again that the agent declined last round; at its limit after
 * round three; otherwise changes requested. A secret-scan match or an
 * allowlist change awaiting approval ends it before any of that, and a scan
 * that could not run is a failure, never a pass.
 */
export function reviewOutcome(input: {
  exported: ReviewExportResult;
  reviewed?: ReviewWorkerResult | undefined;
  round: number;
  previous?:
    Pick<CodeReview, 'findings' | 'triage' | 'state' | 'overriddenBy' | 'round'> | undefined;
}): ReviewOutcome {
  const failed = (error: string): ReviewOutcome => ({
    state: 'failed',
    findings: [],
    secretFindings: [],
    model: null,
    error,
  });
  const { exported } = input;
  if (!exported.ok) return failed(exported.error);
  if (exported.scan === 1 || exported.scan === 4 || exported.scan === 5)
    return {
      state: 'secrets_found',
      findings: [],
      secretFindings: exported.secretFindings,
      model: null,
      error:
        exported.scan === 4
          ? 'The branch changes the secret-scan allowlist; a person must approve it first.'
          : exported.scan === 5
            ? 'The branch adds an inline allow comment; use a reviewed .gitleaksignore entry.'
            : null,
    };
  if (exported.scan !== 0)
    return failed(`The secret scan could not run (exit ${String(exported.scan)}).`);
  const reviewed = input.reviewed;
  if (reviewed === undefined) return failed('The reviewer did not run.');
  if (!reviewed.ok) return failed(reviewed.error);
  const findings = withIds(reviewed, input.round);
  const blocking = findings.filter((finding) => BLOCKING.has(finding.severity));
  const outcome = (state: ReviewOutcome['state']): ReviewOutcome => ({
    state,
    findings,
    secretFindings: [],
    model: reviewed.model,
    error: null,
  });
  if (blocking.length === 0) return outcome('passed');
  const declined = new Set(
    (input.previous?.triage ?? [])
      .filter((entry) => entry.verdict === 'declined')
      .map((entry) => entry.findingId),
  );
  const previousBlocking = new Set(
    (input.previous?.findings ?? [])
      .filter((finding) => BLOCKING.has(finding.severity))
      .map((finding) => finding.id),
  );
  if (blocking.some((finding) => declined.has(finding.id) && previousBlocking.has(finding.id)))
    return outcome('disputed');
  // A person who sent back a review the limit stopped grants one round past it.
  const granted =
    input.previous?.state === 'changes_requested' &&
    input.previous.overriddenBy !== null &&
    input.previous.round >= ROUND_LIMIT;
  if (input.round >= ROUND_LIMIT && !granted) return outcome('round_limit');
  return outcome('changes_requested');
}

/**
 * The previous round for the reviewer, base64 JSON within {@link PRIOR_LIMIT}:
 * blocking findings and their triage first, texts shortened, the rest dropped
 * when it does not fit. Undefined without a previous round.
 */
export function priorRound(
  previous: Pick<CodeReview, 'findings' | 'triage'> | undefined,
): string | undefined {
  if (previous === undefined || previous.findings.length === 0) return undefined;
  const ordered = [...previous.findings].sort(
    (a, b) => Number(BLOCKING.has(b.severity)) - Number(BLOCKING.has(a.severity)),
  );
  const triage = new Map(previous.triage.map((entry) => [entry.findingId, entry]));
  const entries: unknown[] = [];
  for (const finding of ordered) {
    const decision = triage.get(finding.id);
    entries.push({
      ...finding,
      text: finding.text.slice(0, 1500),
      ...(decision === undefined
        ? {}
        : {
            triage: decision.verdict,
            ...(decision.reason ? { reason: decision.reason.slice(0, 1500) } : {}),
          }),
    });
    const encoded = Buffer.from(JSON.stringify({ findings: entries })).toString('base64');
    if (encoded.length > PRIOR_LIMIT) {
      entries.pop();
      break;
    }
  }
  return Buffer.from(JSON.stringify({ findings: entries })).toString('base64');
}

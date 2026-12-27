import { z } from 'zod';
import type { GitCheckReason } from './git.js';

export const gitFailure = z.enum([
  'timeout',
  'signal',
  'missing',
  'not-executable',
  'connectivity',
  'process',
]);
const gitCheck = z
  .object({
    projectRef: z.string().uuid(),
    reason: z.union([gitFailure, z.literal('ok')]),
    outputTruncated: z.boolean(),
  })
  .strict();
const maxChecks = 10;
export const gitChecks = z.array(gitCheck).max(maxChecks);

// A single attempt may inspect thousands of repositories. Keep failures ahead of
// output notices and store only UUIDs the client can join to its visible projects.
export class GitDiagnostics {
  private checks: z.infer<typeof gitChecks> = [];
  private firstFailure?: z.infer<typeof gitFailure>;
  private truncated = false;
  observe = (projectRef: string, reason: GitCheckReason, outputTruncated: boolean) => {
    if (reason === 'ok' && !outputTruncated) return;
    if (reason !== 'ok') this.firstFailure ??= reason;
    this.truncated ||= outputTruncated;
    const candidate = gitCheck.safeParse({ projectRef, reason, outputTruncated });
    if (!candidate.success) return;
    const prior = this.checks.find((item) => item.projectRef === projectRef);
    if (prior) {
      // A project can contain several repositories. Keep the first failure
      // and its own output flag together, replacing an earlier notice.
      if (prior.reason === 'ok') Object.assign(prior, candidate.data);
      return;
    }
    if (this.checks.length < maxChecks) this.checks.push(candidate.data);
    else if (reason !== 'ok') {
      const notice = this.checks.findIndex((item) => item.reason === 'ok');
      if (notice >= 0) this.checks[notice] = candidate.data;
    }
  };
  details() {
    return this.checks.length ? { gitChecks: this.checks } : {};
  }
  failure() {
    return this.firstFailure ? { gitReason: this.firstFailure } : {};
  }
  log() {
    return { ...this.failure(), ...(this.truncated ? { gitOutputTruncated: true } : {}) };
  }
}

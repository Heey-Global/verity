import { z } from 'zod';
import type { CompactRecord } from './compact-format.js';

const projectId = z.string().uuid();

// Process-local, one instance per attempt. Never retain records or warning messages.
export class CompactProgress {
  private direct = 0;
  private rebuilt = 0;
  private excluded = 0;
  private large = 0;
  private directBytes = 0n;
  private rebuiltBytes = 0n;
  private affected = new Map<string, number>();
  private reasons = new Set<Extract<CompactRecord, { type: 'incomplete' }>['reason']>();
  private projects = 0;
  private repositories = 0;
  private copiedBytes = 0n;
  private added: bigint | undefined;
  estimate?: bigint;
  details?: import('./compact-space.js').EstimateDetails;
  worktrees?: ReturnType<import('./worktree-totals.js').WorktreeTotals['read']>;

  observe(item: CompactRecord) {
    switch (item.type) {
      case 'file':
        this.direct++;
        this.directBytes += BigInt(item.size);
        if (item.size >= 100 * 1024 * 1024 && /^(workspaces|sessions)\//.test(item.path))
          this.large++;
        break;
      case 'blob':
        this.rebuilt++;
        this.rebuiltBytes += BigInt(item.size);
        break;
      case 'excluded':
        this.excluded++;
        break;
      case 'incomplete':
        this.affected.set(item.id, 0);
        this.reasons.add(item.reason);
        break;
      case 'project':
        this.projects++;
        if (this.affected.has(item.id)) this.affected.set(item.id, this.projects);
        break;
    }
  }
  copied(bytes: bigint) {
    this.repositories++;
    this.copiedBytes += bytes;
  }
  /** Counters for the server log; `read` is what the app receives. */
  counters() {
    return {
      repositories: this.repositories,
      copiedBytes: String(this.copiedBytes),
      files: this.direct + this.rebuilt,
      bytes: String(this.directBytes + this.rebuiltBytes),
    };
  }
  published(bytes: bigint) {
    this.added = bytes;
  }
  read() {
    return {
      ...(this.details ? { breakdown: this.details } : {}),
      ...(this.worktrees ? { worktrees: this.worktrees } : {}),
      direct: this.direct,
      rebuilt: this.rebuilt,
      excluded: this.excluded,
      large: this.large,
      directBytes: String(this.directBytes),
      rebuiltBytes: String(this.rebuiltBytes),
      projects: this.projects,
      affected: this.affected.size,
      projectRefs: Array.from(this.affected)
        .slice(0, 10)
        .map(([id, n]) => (projectId.safeParse(id).success ? id : n ? '#' + String(n) : null))
        .filter((ref) => ref !== null),
      reasons: [...this.reasons],
      estimate: this.estimate === undefined ? null : String(this.estimate),
      addedBytes: this.added === undefined ? null : String(this.added),
    };
  }
}

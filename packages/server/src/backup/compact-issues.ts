import { BackupFileChangedError, BackupPathError } from './capture-errors.js';
import type { CompactRecord } from './compact-format.js';
import type { CaptureMetadata } from './capture-metadata.js';
import { UNASSIGNED_BACKUP_SCOPE } from './inventory.js';

type Issue = Extract<CompactRecord, { type: 'incomplete' }>;
export class InvalidCheckout extends Error {}

// Only use this classifier at a source read boundary. In particular, failures
// writing the private spool, index or destination must escape the capture.
export function sourceReason(error: unknown): Issue['reason'] | undefined {
  if (error instanceof BackupFileChangedError) return 'unstable';
  if (error instanceof InvalidCheckout) return 'invalid-git';
  if (error instanceof BackupPathError) return 'unreadable';
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return 'unstable';
  if (code === 'EACCES' || code === 'EPERM') return 'unreadable';
  return undefined;
}

export class CheckoutIssues {
  private paths = new Map<string, Set<Issue['reason']>>();
  constructor(private signal: AbortSignal) {}
  add(path: string, reason: Issue['reason']) {
    this.signal.throwIfAborted();
    const [scope, name] = path.split('/');
    if (!name || !['workspaces', 'sessions'].includes(scope!))
      throw new Error('Unscoped checkout failure');
    const root = scope + '/' + name;
    const reasons = this.paths.get(root) ?? new Set<Issue['reason']>();
    reasons.add(reason);
    this.paths.set(root, reasons);
  }
  source = (path: string, error: unknown) => {
    const reason = sourceReason(error);
    if (!reason) throw error;
    this.add(path, reason);
  };
  has(path: string) {
    return this.paths.has(path.split('/', 2).join('/'));
  }
  *records(projects: CaptureMetadata['projects']): Generator<Issue> {
    const owners = new Map(projects.flatMap((p) => p.paths.map((path) => [path, p.id] as const)));
    for (const [path, reasons] of this.paths) {
      const id = owners.get(path);
      if (!id || id === UNASSIGNED_BACKUP_SCOPE) throw new Error('Unowned checkout failure');
      for (const reason of reasons) yield { type: 'incomplete', id, path, reason };
    }
  }
}

import { dirname, basename } from 'node:path';

// Only literal rules for direct children of an indexed checkout are unambiguous
// here. Never evaluate project config, global excludes, attributes or filters.
// Unsupported rules leave the entire unmatched group unknown.
type Root = { names: Set<string>; files: Map<string, bigint>; valid: boolean };

export class WorktreeTotals {
  private roots = new Map<string, Root>();
  private rules = new Map<string, Root>();
  private remaining = 1024 * 1024;
  private referenced = 0n;
  private changed = 0n;
  private unmatched = 0n;

  register(root: string, repoKey: string) {
    if (this.roots.size >= 256 || root.length > 512) return;
    const group: Root = { names: new Set(), files: new Map(), valid: true };
    this.roots.set(root, group);
    this.rules.set(root + '/.gitignore', group);
    this.rules.set('git/' + repoKey + '/git/info/exclude', group);
  }

  // Read only already captured bytes. No reopening live paths, parsing
  // unbounded input or retaining contents in the published progress object.
  rule(path: string) {
    const group = this.rules.get(path);
    if (!group || !group.valid) return undefined;
    group.valid = false;
    return (contents: Buffer | undefined) => {
      if (!contents || contents.length > 8192 || contents.length > this.remaining) return;
      this.remaining -= contents.length;
      for (const line of contents.toString('utf8').split(/\r?\n/u)) {
        if (!line || line.startsWith('#')) continue;
        if (!/^\/?[a-zA-Z0-9._-]+$/u.test(line) || group.names.size >= 256) return;
        group.names.add(line.replace(/^\//u, ''));
      }
      group.valid = true;
    };
  }
  file(path: string, size: number, kind: 'file' | 'blob', indexed: boolean) {
    const bytes = BigInt(size);
    if (kind === 'blob') this.referenced += bytes;
    else if (indexed) this.changed += bytes;
    else {
      this.unmatched += bytes;
      const group = this.roots.get(dirname(path));
      if (!group?.valid || size === 0 || basename(path) === '.git') return;
      const cost = 128 + path.length * 2;
      if (cost > this.remaining) return;
      this.remaining -= cost;
      group.files.set(basename(path), bytes);
    }
  }

  read() {
    let ignored = 0n,
      untracked = 0n;
    for (const group of this.roots.values()) {
      if (!group.valid) continue;
      for (const [name, bytes] of group.files) {
        if (group.names.has(name)) ignored += bytes;
        else untracked += bytes;
      }
    }
    return {
      referencedBytes: String(this.referenced),
      changedBytes: String(this.changed),
      ignoredBytes: String(ignored),
      untrackedBytes: String(untracked),
      unknownBytes: String(this.unmatched - ignored - untracked),
    };
  }
}

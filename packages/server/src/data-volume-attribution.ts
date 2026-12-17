import { createHash } from 'node:crypto';
import { z } from 'zod';

const count = z.number().int().nonnegative();
const id = z.string().regex(/^[a-f0-9]{16}$/u);
const category = z.string().regex(/^[a-zA-Z]{1,40}$/u);
const object = z.object({ id, project: id.nullable(), category, bytes: count, linkedBytes: count });
const project = z.object({ project: id, bytes: count, categories: z.record(category, count) });
const cap = 1000;
const top = 20;
export const attributionSchema = z.object({
  projects: z.array(project).max(cap),
  largest: z.array(object).max(400),
  omittedObjects: count,
  omittedProjects: count,
  unassignedBytes: count,
  unassignedEntries: count,
  complete: z.boolean(),
});
export type Attribution = z.infer<typeof attributionSchema>;
export const attributionCheckpoint = attributionSchema.extend({
  open: z.array(z.tuple([count.max(512), object])).max(512),
  ownerDigest: id.nullable(),
});
type Item = z.infer<typeof object>;
type Owner = { id: string; owner: string; repo: string; cloneDir?: string | null | undefined };
const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);

// A directory's bytes belong to just one group. For example a dependency
// directory under a session is excluded from that session's sources.
function boundary(path: string[], kind: string) {
  switch (kind) {
    case 'sources':
      return path[2] === '.verity-sessions' ? 4 : 2;
    case 'dependencies':
      return path.indexOf('node_modules') + 1;
    case 'git':
      return 3;
    case 'preservedDependencies':
      return 7;
    case 'dependencyStore':
      return 5;
    case 'packageCache':
    case 'sessionHomes':
    case 'turns':
      return 4;
    case 'toolCaches':
      return 6;
    case 'runnerState':
    case 'documentArchives':
      return 3;
    case 'unknown':
      return 1;
    default:
      return 2;
  }
}

const descending = (a: Item, b: Item) => b.bytes - a.bytes || a.id.localeCompare(b.id);

// Only active ancestors and twenty finished objects per category need
// to survive a pass. Object keys are opaque even in the scan checkpoint.
export class VolumeAttribution {
  private open = new Map<number, Item>();
  private ranked = new Map<string, Item[]>();
  private totals = new Map<string, z.infer<typeof project>>();
  private owners = new Map<string, string | null>();
  private ownerDigest: string | null = null;
  private omittedObjects = 0;
  private omittedProjects = 0;
  private unassignedBytes = 0;
  private unassignedEntries = 0;
  private complete = true;
  constructor(saved?: z.infer<typeof attributionCheckpoint>) {
    if (!saved) return;
    this.open = new Map(saved.open);
    for (const row of saved.largest) {
      const group = this.ranked.get(row.category) ?? [];
      if (group.length >= top) throw new Error('Invalid volume ranking');
      group.push(row);
      this.ranked.set(row.category, group);
    }
    this.totals = new Map(saved.projects.map((row) => [row.project, row]));
    this.ownerDigest = saved.ownerDigest;
    this.complete = saved.complete;
    this.omittedProjects = saved.omittedProjects;
    this.omittedObjects = saved.omittedObjects;
    this.unassignedBytes = saved.unassignedBytes;
    this.unassignedEntries = saved.unassignedEntries;
  }
  async prepare(list?: () => Promise<readonly Owner[]>) {
    this.owners.clear();
    if (!list) {
      this.complete = false;
      return;
    }
    try {
      const rows = await list();
      this.omittedProjects = Math.max(this.omittedProjects, rows.length - cap);
      // Keep checking for ambiguous names even after the map reaches capacity.
      for (const [index, row] of rows.entries()) {
        const key = digest(row.id);
        const clone = row.cloneDir ?? row.owner + '-' + row.repo;
        for (const dir of ['id/' + row.id, 'clone/' + clone]) {
          if (this.owners.has(dir)) {
            this.owners.set(dir, null);
            this.complete = false;
          } else if (index < cap) this.owners.set(dir, key);
        }
      }
      const identity = digest(
        JSON.stringify([...this.owners].sort(([a], [b]) => a.localeCompare(b))),
      );
      if (this.ownerDigest !== null && this.ownerDigest !== identity) {
        this.complete = false;
        // An open directory from a prior pass can also have changed owner.
        for (const entry of this.open.values()) entry.project = null;
        this.owners.clear();
      } else this.ownerDigest = identity;
    } catch {
      this.complete = false;
      for (const entry of this.open.values()) entry.project = null;
      this.owners.clear();
    }
  }
  add(path: string[], kind: string, bytes: number, linked: boolean, directory: boolean) {
    const depth = Math.min(boundary(path, kind), path.length);
    let item = this.open.get(depth);
    if (!item) {
      const [area, owner] = path;
      const key = !owner
        ? null
        : area === 'workspaces'
          ? this.owners.get('clone/' + owner)
          : area === 'runners' ||
              area === 'document-archives' ||
              (area === 'knowledge' && owner !== 'shared')
            ? this.owners.get('id/' + owner)
            : null;
      item = {
        id: digest(JSON.stringify(path.slice(0, depth))),
        category: kind,
        bytes: 0,
        linkedBytes: 0,
        project: key ?? null,
      };
      this.open.set(depth, item);
    }
    item.bytes += bytes;
    if (linked) item.linkedBytes += bytes;
    if (item.project) {
      const total: z.infer<typeof project> = this.totals.get(item.project) ?? {
        project: item.project,
        bytes: 0,
        categories: {},
      };
      total.bytes += bytes;
      total.categories[kind] = (total.categories[kind] ?? 0) + bytes;
      this.totals.set(item.project, total);
    } else {
      this.unassignedBytes += bytes;
      this.unassignedEntries++;
    }
    if (!directory && path.length === depth) this.close(depth);
  }
  close(depth: number) {
    const item = this.open.get(depth);
    if (!item) return;
    this.open.delete(depth);
    const group = this.ranked.get(item.category) ?? [];
    group.push(item);
    group.sort(descending);
    if (group.length > top) {
      group.pop();
      this.omittedObjects++;
    }
    this.ranked.set(item.category, group);
  }
  summary(): Attribution {
    return {
      projects: [...this.totals.values()].sort((a, b) => b.bytes - a.bytes),
      largest: [...this.ranked.values()].flat().sort(descending),
      omittedObjects: this.omittedObjects,
      omittedProjects: this.omittedProjects,
      unassignedBytes: this.unassignedBytes,
      unassignedEntries: this.unassignedEntries,
      complete: this.complete && this.omittedProjects === 0,
    };
  }
  toJSON() {
    return { ...this.summary(), ownerDigest: this.ownerDigest, open: [...this.open] };
  }
}

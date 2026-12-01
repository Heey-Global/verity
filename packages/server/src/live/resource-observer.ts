import { createHash } from 'node:crypto';
import { liveResourceInterval, type LiveResource } from '@verity/events';

/** Reads a resource. `validator` is the tag of the last answer read in full;
 * a route that supports it answers 304 with no body when nothing changed, and
 * `etag` carries the tag of a full answer. */
type Reader = (
  resource: LiveResource,
  validator?: string,
) => Promise<{ statusCode: number; body: string; etag?: string | undefined }>;
/** `pr-status`: a pull request status changed; `pr-read`: a pull request read
 * finished, and its answer is the change. */
type InvalidationSource = 'pr-status' | 'pr-read';
type Listener = { read: Reader; changed: () => void; initial: boolean };
type Entry = {
  resource: LiveResource;
  listeners: Set<Listener>;
  digest?: string;
  /** The tag of the answer `digest` was taken from. */
  etag?: string | undefined;
  /** Whether that answer showed provisioning, which a 304 cannot show again. */
  provisioning?: boolean;
  authorized?: boolean;
  running: boolean;
  pending: boolean;
  next: number;
};

/** Shared observation of external state. Devices receive only invalidations;
 * the normal HTTP read remains the authorization and data-delivery boundary. */
export class ResourceObserver {
  private readonly entries = new Map<string, Entry>();
  private readonly invalidationListeners = new Set<
    (path: string, source?: InvalidationSource) => void
  >();
  private readonly timer: ReturnType<typeof setInterval>;
  private closed = false;
  private sweeping = false;
  private activeReads = 0;
  constructor() {
    this.timer = setInterval(() => void this.sweep(), 500);
    this.timer.unref();
  }

  watch(
    userKey: string,
    resource: LiveResource,
    read: Reader,
    changed: () => void,
  ): (() => void) | undefined {
    if (this.closed || liveResourceInterval(resource.path) === undefined) return undefined;
    const key = JSON.stringify([userKey, resource]);
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= 2048) return undefined;
      entry = { resource, listeners: new Set(), running: false, pending: false, next: 0 };
      this.entries.set(key, entry);
    }
    const listener = { read, changed, initial: true };
    entry.listeners.add(listener);
    if (!entry.running) entry.next = 0;
    void this.sweep();
    return () => {
      entry.listeners.delete(listener);
      if (entry.listeners.size === 0) this.entries.delete(key);
    };
  }

  onInvalidate(listener: (path: string, source?: InvalidationSource) => void): () => void {
    this.invalidationListeners.add(listener);
    return () => {
      this.invalidationListeners.delete(listener);
    };
  }

  invalidate(path: string, source?: InvalidationSource): void {
    const resourcePath = path.split('?')[0]!;
    for (const listener of this.invalidationListeners) listener(resourcePath, source);
    this.refresh(resourcePath);
  }

  refresh(path: string): void {
    const parts = path.split('/');
    for (const entry of this.entries.values()) {
      const watched = entry.resource.path.split('?')[0]!.split('/');
      let affected = false;
      if (parts[1] === 'sessions') {
        affected =
          watched[1] === 'sessions' && (watched[2] === undefined || watched[2] === parts[2]);
        if (affected && watched[2] !== undefined) {
          const family = parts[3];
          // Read-state and presentation writes cannot change Git or listeners.
          // Keep unknown mutations broad so new routes retain safe invalidation.
          if (family === 'seen') affected = false;
          else if (family === 'links' || family === 'linked-message-approvals')
            affected = watched[3] === 'links' || watched[3] === 'linked-message-approvals';
          else if (family === 'permissions' || family === 'queue')
            affected = watched[3] === 'activity' || watched[3] === 'linked-message-approvals';
          else if (
            ['branches', 'activity', 'google-status', 'vulnerability-scan'].includes(family ?? '')
          )
            affected = watched[3] === family;
        }
      } else if (parts[1] === 'projects')
        affected =
          watched[1] === 'projects' &&
          (watched[2] === undefined || parts[2] === undefined || watched[2] === parts[2]);
      else if (parts[1] === 'tasks') affected = watched[1] === 'tasks';
      else if (parts[1] === 'server') affected = watched[1] === 'server';
      else if (['settings', 'secret', 'github', 'onboarding'].includes(parts[1] ?? ''))
        affected = ['settings', 'onboarding'].includes(watched[1] ?? '');
      // Account and inherited project grants also change focused session badges.
      if (
        watched[1] === 'sessions' &&
        watched[3] === 'google-status' &&
        (parts[1] === 'google' || (parts[1] === 'projects' && parts[3] === 'google'))
      )
        affected = true;
      if (!affected) continue;
      entry.next = 0;
      if (entry.running) entry.pending = true;
    }
    void this.sweep();
  }

  private sweep(): void {
    if (this.sweeping || this.closed) return;
    this.sweeping = true;
    try {
      for (const [key, entry] of [...this.entries]) {
        if (this.closed || this.activeReads >= 2) break;
        if (entry.running || entry.next > Date.now()) continue;
        // Rotate dispatched entries so repeated invalidations cannot starve
        // other resources while one slow backend read occupies a slot.
        this.entries.delete(key);
        this.entries.set(key, entry);
        this.activeReads += 1;
        void this.sample(entry).finally(() => {
          this.activeReads -= 1;
          this.sweep();
        });
      }
    } finally {
      this.sweeping = false;
    }
  }

  private async sample(entry: Entry): Promise<void> {
    if (this.closed || entry.running || entry.listeners.size === 0) return;
    entry.running = true;
    try {
      const listener = entry.listeners.values().next().value!;
      // The overview lists run to hundreds of kilobytes; revalidating spares
      // copying and hashing an answer that is the one compared last time.
      const baseline = entry.digest;
      const validator = baseline === undefined ? undefined : entry.etag;
      const answer = await listener.read(entry.resource, validator);
      if (this.closed || entry.listeners.size === 0) return;
      // Unchanged only against the answer the tag was sent for.
      const unchanged =
        answer.statusCode === 304 && validator !== undefined && entry.digest === baseline;
      if (answer.statusCode === 304 && !unchanged) {
        // A 304 for another answer says nothing about this one: read again.
        entry.pending = true;
        return;
      }
      const result = unchanged ? { ...answer, statusCode: 200 } : answer;
      const digest = unchanged
        ? baseline!
        : createHash('sha256').update(String(result.statusCode)).update(result.body).digest('hex');
      if (result.statusCode >= 200 && result.statusCode < 300) {
        for (const current of entry.listeners) {
          // A write can land between the screen's read and subscription. The
          // first authorized snapshot therefore always prompts a fresh read.
          if (current.initial || (entry.digest !== undefined && entry.digest !== digest))
            current.changed();
          current.initial = false;
        }
      }
      if (
        entry.authorized === true &&
        (result.statusCode === 401 || result.statusCode === 403 || result.statusCode === 404)
      ) {
        for (const current of entry.listeners) current.changed();
      }
      entry.authorized = result.statusCode >= 200 && result.statusCode < 300;
      // Provisioning needs prompt observation even with the list cache enabled.
      const provisioning = unchanged
        ? entry.provisioning === true
        : /"(?:lifecycleState|state)":"(?:cloning|container_starting|sleeping_starting|waking)"/u.test(
            result.body,
          );
      if (!entry.pending && !unchanged) {
        entry.digest = digest;
        entry.etag = entry.authorized ? answer.etag : undefined;
        entry.provisioning = provisioning;
      }
      entry.next = Date.now() + (provisioning ? 2_000 : liveResourceInterval(entry.resource.path)!);
    } catch {
      // The next backend observation retries; a transient read must not drop a
      // subscription or erase the client's last successful result.
      entry.next = Date.now() + 3_000;
    } finally {
      entry.running = false;
      if (entry.pending) {
        entry.pending = false;
        entry.next = 0;
      }
    }
  }

  close(): void {
    this.closed = true;
    clearInterval(this.timer);
    this.entries.clear();
  }
}

/** FIFO behind the active lease. Cancellation removes only the caller's slot. */
export class BuildQueue {
  private readonly entries: Array<{ project: string | undefined; wake: () => void }> = [];
  get length() {
    return this.entries.length;
  }
  shift() {
    return this.entries.shift()?.wake;
  }
  position(project: string) {
    const index = this.entries.findIndex((entry) => entry.project === project);
    return index < 0 ? undefined : { position: index + 2, total: this.length + 1 };
  }
  enqueue(project?: string, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      signal?.throwIfAborted();
      const entry = {
        project,
        wake: () => {
          signal?.removeEventListener('abort', cancel);
          resolve();
        },
      };
      const cancel = () => {
        const index = this.entries.indexOf(entry);
        if (index < 0) return;
        this.entries.splice(index, 1);
        reject(new Error('Update stopped by request.'));
      };
      this.entries.push(entry);
      signal?.addEventListener('abort', cancel, { once: true });
    });
  }
}

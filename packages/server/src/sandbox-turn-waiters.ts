/**
 * Sessions whose turn is parked outside a project's sandbox, waiting for Verity
 * to repair, replace or wake it.
 *
 * The busy probe reports every running turn, and a turn that waits for the
 * sandbox is running. Counting it as activity made the wait circular: an
 * automatic replacement deferred because of the turn, and the turn waited for
 * that replacement — after a Server update several projects stayed down this
 * way until the Server restarted. A parked turn cannot be interrupted by a
 * replacement (it has not entered the sandbox) and is exactly what the
 * replacement is for, so lifecycle checks leave it out. Every other turn, dev
 * server, preview and unknown activity keeps protecting the sandbox.
 *
 * Registration is counted per project and session, because one session can wait
 * through several paths at once (its own repair and a shared barrier), and is
 * removed by the waiter itself when it stops waiting for any reason.
 */
export class SandboxTurnWaiters {
  private readonly waiting = new Map<string, Map<string, number>>();

  /** Mark the sessions as parked until the returned function is called. */
  park(projectId: string, sessionIds: Iterable<string> | undefined): () => void {
    const ids = [...(sessionIds ?? [])];
    if (ids.length === 0) return () => undefined;
    const project = this.waiting.get(projectId) ?? new Map<string, number>();
    this.waiting.set(projectId, project);
    for (const id of ids) project.set(id, (project.get(id) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      for (const id of ids) {
        const remaining = (project.get(id) ?? 1) - 1;
        if (remaining > 0) project.set(id, remaining);
        else project.delete(id);
      }
      if (project.size === 0 && this.waiting.get(projectId) === project)
        this.waiting.delete(projectId);
    };
  }

  /** Keep the sessions parked while `wait` runs, whatever it settles to. */
  async during<T>(
    projectId: string,
    sessionIds: Iterable<string> | undefined,
    wait: () => Promise<T>,
  ): Promise<T> {
    const unpark = this.park(projectId, sessionIds);
    try {
      return await wait();
    } finally {
      unpark();
    }
  }

  /**
   * `except` plus every session parked for this project. Live, like `except`
   * itself: a probe that is still waiting also leaves out a session that joins
   * `except` or parks after it started. When nobody beyond `except` is parked,
   * `except` is returned as it is.
   */
  exceptParked(
    projectId: string,
    except: ReadonlySet<string> | undefined,
  ): ReadonlySet<string> | undefined {
    const parked = this.waiting.get(projectId);
    if (parked === undefined || [...parked.keys()].every((id) => except?.has(id) === true))
      return except;
    const union = new Set([...(except ?? []), ...parked.keys()]);
    const snapshot = union.has.bind(union);
    union.has = (id: string) =>
      snapshot(id) || except?.has(id) === true || this.waiting.get(projectId)?.has(id) === true;
    return union;
  }
}

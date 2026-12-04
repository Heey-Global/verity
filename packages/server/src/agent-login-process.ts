import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { collectProcessTree, PROCESS_TREE_KILL_GRACE_MS, signalProcessTree } from '@verity/session';

/** PTY children can lead their own session, so killing only the launcher leaks them. */
export async function stopLoginProcess(child: ChildProcessWithoutNullStreams): Promise<void> {
  const descendants =
    child.pid === undefined ? new Map<number, string>() : collectProcessTree(child.pid);
  let closed = false;
  const closing = new Promise<void>((resolve) => {
    child.once('close', () => {
      closed = true;
      resolve();
    });
  });
  signalProcessTree(descendants, 'SIGTERM');
  child.kill('SIGTERM');
  // Keep the captured identities even if the launcher exits and its child is reparented.
  await new Promise<void>((resolve) => setTimeout(resolve, PROCESS_TREE_KILL_GRACE_MS));
  const capture = (pid: number): void => {
    for (const [descendant, startTime] of collectProcessTree(pid)) {
      descendants.set(descendant, startTime);
    }
  };
  if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    capture(child.pid);
  }
  // An original descendant may still own new children even after the launcher exited.
  signalProcessTree(new Map(descendants), 'SIGKILL', { kill: capture });
  signalProcessTree(descendants, 'SIGKILL');
  child.kill('SIGKILL');
  if (closed) return;
  let deadline: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      closing,
      new Promise<never>((_, reject) => {
        deadline = setTimeout(
          () => reject(new Error('Provider login process did not close after SIGKILL')),
          PROCESS_TREE_KILL_GRACE_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
}

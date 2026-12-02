// Waits until a session has no turn running and nothing queued, following the
// live activity signal rather than polling on a timer. Gives up after two minutes.
import type { VerityClient } from '@verity/mobile';

import { subscribeLiveRefresh } from './liveConnection';

export async function waitForSessionIdle(client: VerityClient, sessionId: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let finished = false;
    let reading = false;
    let again = false;
    let detach = () => {};
    const timeout = setTimeout(
      () =>
        finish(
          new Error(
            'The session is still busy. The meeting prompt will retry when this chat opens again.',
          ),
        ),
      120_000,
    );
    const finish = (error?: unknown): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      detach();
      if (error) reject(error);
      else resolve();
    };
    const read = async (): Promise<void> => {
      if (finished) return;
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        const activity = await client.getActivity(sessionId);
        if (!activity.busy && activity.queued.length === 0) finish();
      } catch (error) {
        finish(error);
      } finally {
        reading = false;
        if (again && !finished) {
          again = false;
          void read();
        }
      }
    };
    detach = subscribeLiveRefresh(
      client,
      read,
      (path) => path === `/sessions/${encodeURIComponent(sessionId)}/activity`,
      [{ path: `/sessions/${encodeURIComponent(sessionId)}/activity` }],
    );
    void read();
  });
}

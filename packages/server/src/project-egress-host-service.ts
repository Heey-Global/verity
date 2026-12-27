import type { Server } from 'node:http';
import { z } from 'zod';

export function verifyProjectEgressServiceManager(version: string, init: string): void {
  const release = /^systemd (\d+)\b/u.exec(version)?.[1];
  if (init.trim() !== 'systemd' || release === undefined || Number(release) < 249)
    throw new Error('Project egress requires systemd >=249 as PID 1');
}

export function verifyProjectEgressDockerHost(value: unknown): void {
  z.object({
    OSType: z.literal('linux'),
    // Native startup preflight separately requires production acceptance or an
    // updater-authorized Staging descriptor binding this exact host version.
    ServerVersion: z.enum(['29.8.0', '29.9.2', '29.9.3', '29.10.0', '29.10.1', '29.10.2']),
    LiveRestoreEnabled: z.literal(false),
    SecurityOptions: z
      .array(z.string())
      .refine((items) => !items.some((item) => item.includes('rootless'))),
  }).parse(value);
}

type ControlServer = Pick<Server, 'close' | 'closeAllConnections'>;

/** Readiness belongs to a validated controller, not merely a running process. */
export async function serveProjectEgressHost(deps: {
  restore(): Promise<void>;
  deny(): Promise<void>;
  verifyHost(): Promise<void>;
  revalidate(): Promise<void>;
  listen(): Promise<ControlServer>;
  notifyReady(): Promise<void>;
}): Promise<{ stop(): Promise<void> }> {
  await deps.restore();
  await deps.verifyHost();
  await deps.revalidate();
  const server = await deps.listen();
  let stopping: Promise<void> | undefined;
  const stop = () => {
    stopping ??= (async () => {
      // Close admission before draining the controller's serialized operations.
      // A refused command still gets its answer: cutting its connection turned a
      // named refusal into `service_unreachable` with an unknown outcome.
      const closed = new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      try {
        await deps.deny();
        await new Promise<void>((resolve) => setImmediate(resolve));
      } finally {
        server.closeAllConnections();
      }
      await closed;
    })();
    return stopping;
  };
  try {
    await deps.notifyReady();
  } catch (error) {
    await stop();
    throw error;
  }
  return { stop };
}

// Never await shutdown inside the host queue it drains. If a kernel or Docker
// operation stalls, systemd still runs the independent ExecStopPost deny fence.
export function hostShutdown(drain: () => Promise<void>, exit: (code: number) => void) {
  let stopping = false;
  return (fatal: boolean) => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => exit(1), 8000);
    const finish = (code: number) => {
      clearTimeout(deadline);
      exit(code);
    };
    void drain().then(
      () => finish(fatal ? 1 : 0),
      () => finish(1),
    );
  };
}

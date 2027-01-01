import { execFile } from 'node:child_process';
import type { LaunchReply, LaunchRequest } from './exec-launcher.js';

/**
 * Runs short commands for the Server (see `exec-launcher.ts`). Self-contained on
 * purpose: development and tests load this file directly as TypeScript, where a
 * runtime import of a sibling `.js` module would not resolve.
 */
// The Server finishes its own shutdown, including commands still running here.
// This process ends with the channel, never ahead of it on a shared signal.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => undefined);
process.on('disconnect', () => process.exit(0));

const reply = (message: LaunchReply): void => {
  // A closed channel ends this process through `disconnect`.
  process.send?.(message, () => undefined);
};

process.on('message', ({ id, command, args, options }: LaunchRequest) => {
  const failed = (error: Error, stdout: string, stderr: string): void => {
    // `cause` and prototypes do not survive the channel; execFile's own fields do.
    reply({ id, error: { ...error, message: error.message, stdout, stderr } });
  };
  try {
    execFile(command, args, { ...options, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) failed(error, stdout, stderr);
      else reply({ id, stdout, stderr });
    });
  } catch (error) {
    // Invalid arguments throw synchronously; they must not end the other commands.
    failed(error instanceof Error ? error : new Error(String(error)), '', '');
  }
});

reply({ ready: true });

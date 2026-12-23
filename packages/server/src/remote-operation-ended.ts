/** The remote operations a build attempt records; see build-storage.ts. */
export const REMOTE_OPERATIONS = ['build-export', 'image-import', 'protected-build'] as const;
export type RemoteOperation = (typeof REMOTE_OPERATIONS)[number];
// A failing transport is not an answer from the remote side: the work may still run.
const TRANSPORT_FAILURE =
  /rpc error|\b(?:Unavailable|Canceled|DeadlineExceeded|Unknown|Internal|Aborted):|deadline exceeded|connection (?:reset|refused|lost|closed|closing)|broken pipe|transport is closing|error reading from server|context canceled|i\/o timeout|EOF\s*$/i;
/**
 * Whether a failed remote command's own output proves that the remote side answered
 * with a final result, so nothing of it can still be running.
 *
 * Deliberately narrow, and read from the client's own last report rather than from
 * any line: build steps print arbitrary text, including text that looks like a
 * BuildKit error. For an export, the client's last `ERROR:` line must be the solve
 * report (`failed to solve:`, optionally wrapped in `failed to build:`) and name a
 * build step's process exit — the solve's own verdict. For an import, the last line
 * must be the Engine's `Error response from daemon:` and not a transport failure.
 * Everything else — a killed client, a timeout, a lost connection, any other error —
 * leaves the remote state unknown, and reconciliation decides later.
 */
export function remoteOperationEnded(operation: RemoteOperation, output: string): boolean {
  // Only the authenticated build supervisor can establish termination; default
  // BuildKit idleness and build-produced output say nothing about a private worker.
  if (operation === 'protected-build') return false;
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (operation === 'build-export') {
    // Newer buildx wraps the solve error as `ERROR: failed to build: failed to solve:`.
    // The client's last `ERROR:` line is its final report; a later transport error
    // must win over an earlier step verdict.
    const verdict = lines
      .filter((line) => line.startsWith('ERROR: '))
      .at(-1)
      ?.replace(/^ERROR: failed to build: (?=failed to solve:)/, 'ERROR: ');
    return (
      verdict !== undefined &&
      /^ERROR: failed to solve: process ".*" did not complete successfully: exit code: \d+$/.test(
        verdict,
      ) &&
      !TRANSPORT_FAILURE.test(verdict)
    );
  }
  const answer = lines.filter((line) => !line.startsWith('Build command exited')).at(-1);
  return (
    answer !== undefined &&
    answer.startsWith('Error response from daemon:') &&
    !TRANSPORT_FAILURE.test(answer)
  );
}

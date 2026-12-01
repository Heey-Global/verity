/**
 * Why the Sandbox cannot host this turn, or `undefined` when it can.
 *
 * A capability the supervisor does not report at all means its toolkit predates
 * it, and recreating the Sandbox with the current toolkit is the repair. A
 * capability it reports as `false` means the toolkit has it but its own probe
 * failed in this Sandbox. Usually the container runtime refused the isolation
 * the helper builds, and the supervisor log names the refused step. Telling the
 * operator to recreate the Sandbox then sends them in a circle: the new Sandbox
 * fails the same probe.
 */
export function missingSecurityBoundaryMessage(
  capabilities: Record<string, unknown>,
  required: { persistentSessionHomes: boolean; planning: boolean },
): string | undefined {
  const needed = [
    'managedAgentConfig',
    ...(required.persistentSessionHomes ? ['persistentSessionHomes'] : []),
    ...(required.planning ? ['planningIsolation'] : []),
  ];
  const unavailable = needed.filter((name) => capabilities[name] !== true);
  if (unavailable.length === 0) return undefined;
  if (unavailable.some((name) => capabilities[name] === undefined))
    return 'Required agent security boundaries are unavailable; recreate the Sandbox with the updated toolkit';
  return (
    `Required agent security boundaries are unavailable in this Sandbox (${unavailable.join(', ')}); ` +
    'its script isolation probe failed, so the container runtime refuses the isolation the toolkit needs. ' +
    'The runner supervisor log names the refused step ("worktree entry scripts are disabled")'
  );
}

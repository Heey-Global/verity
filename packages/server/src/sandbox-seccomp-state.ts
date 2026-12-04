import { join } from 'node:path';

import { carriesCurrentSeccompProfile } from './project-sandbox-seccomp.js';
import { readSupervisorScriptIsolation } from './runner-supervisor-probes.js';

/**
 * How a Sandbox's seccomp profile stands against the one the Server would give it now.
 *
 * - `current`: it carries the current profile, or its runtime needs none.
 * - `stale`: it was created with another profile, but its Runner still confines entry
 *   scripts and agents, or cannot say. It works; replacing it can wait until it is idle,
 *   and a fleet of them is replaced a few at a time.
 * - `broken`: it was created with another profile and its Runner reports that script
 *   isolation failed. No agent can start in it, so it is replaced at once. That is what
 *   every Sandbox created under Docker's default profile reports once runsc enforces it.
 */
export type SeccompProfileState = 'current' | 'stale' | 'broken';

/** Classify `container`, asking its Runner only when the profile label is out of date. */
export async function seccompProfileState(
  container: { runtime?: string | undefined; labels?: Record<string, string> | undefined },
  scriptIsolation: (() => Promise<boolean | undefined>) | undefined,
): Promise<SeccompProfileState> {
  if (carriesCurrentSeccompProfile(container)) return 'current';
  return (await scriptIsolation?.()) === false ? 'broken' : 'stale';
}

/**
 * {@link seccompProfileState} for a Sandbox the provisioner manages, whose Runner socket
 * lives at `<dataVolumeRoot>/<runnerDir>`. Without a data volume there is no Runner to ask,
 * and a stale label reads `stale`, never `broken`.
 */
export function sandboxSeccompState(
  opts: {
    dataVolumeRoot?: string | undefined;
    supervisorScriptIsolation?: ((runtimePath: string) => Promise<boolean | undefined>) | undefined;
  },
  container: Parameters<typeof seccompProfileState>[0] | null | undefined,
  runnerDir: string,
): Promise<SeccompProfileState> {
  if (container == null) return Promise.resolve('current');
  const root = opts.dataVolumeRoot;
  const probe = opts.supervisorScriptIsolation ?? readSupervisorScriptIsolation;
  return seccompProfileState(
    container,
    root === undefined ? undefined : () => probe(join(root, runnerDir)),
  );
}

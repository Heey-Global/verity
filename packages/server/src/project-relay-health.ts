import type { ProjectRecord } from '@verity/store';
import { originalSandbox, type ProjectRelayBinding } from './project-relay-lifecycle.js';
import type { ProjectRelayControl } from './provisioner.js';

/** What the relay health probe needs from the provisioner that owns the sandbox. */
export interface RelayHealthHost {
  projectRelay: Pick<ProjectRelayControl, 'isHealthy' | 'resume'>;
  /** The project's current record; callers may hold a stale snapshot. */
  currentProject(projectId: string): Promise<ProjectRecord | undefined>;
  /** The relay binding of this generation, with its recorded egress. */
  relayBinding(project: ProjectRecord, containerGeneration: string): Promise<ProjectRelayBinding>;
}

/**
 * Is the relay behind the project's original sandbox of this generation still
 * live? Reported only when the sandbox carries a generation and the relay control
 * can answer; otherwise the health stays UNKNOWN (undefined), never `false`. A
 * probe that throws also reads unknown: a flaky Docker call must not be able to
 * condemn a working sandbox to a recreate.
 *
 * An unhealthy relay is adopted in place (after a Server restart this process
 * holds none) unless the project is asleep or waking: that relay belongs to sleep
 * and wake. Adopting it registers the generation without capabilities behind the
 * back of the wake that must reactivate it, and every later wake was refused as
 * "project relay already active" until a deprovision cleared it. The state read
 * can still race a sleep that begins right after it; wake itself retires such a
 * leftover registration, so that is the guarantee and this check the first line.
 */
export async function probeRelayHealth(
  host: RelayHealthHost,
  project: ProjectRecord,
  containerGeneration: string | undefined,
): Promise<boolean | undefined> {
  const relay = host.projectRelay;
  const isHealthy = relay.isHealthy;
  if (isHealthy === undefined || containerGeneration === undefined) return undefined;
  try {
    const sandbox = originalSandbox(project.id);
    if (await isHealthy({ sandbox, containerGeneration })) return true;
    if (relay.resume === undefined) return false;
    const current = await host.currentProject(project.id);
    // Gone since the caller's snapshot: adopting would re-register a generation
    // that deprovision just released, where the relay GC can no longer reach it.
    if (current === undefined) return undefined;
    const state = current.state;
    if (state === 'sleeping_starting' || state === 'sleeping' || state === 'waking')
      return undefined;
    if (!(await relay.resume(await host.relayBinding(project, containerGeneration)))) return false;
    return await isHealthy({ sandbox, containerGeneration });
  } catch {
    return undefined;
  }
}

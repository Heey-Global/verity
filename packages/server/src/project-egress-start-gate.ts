import type { ProjectEgressLifecycle } from './project-egress-lifecycle.js';

/** The host lifecycle a new generation must use while protection is on. Callers ask
 * before they stop, retire or replace anything, so a service that does not answer
 * leaves the previous Sandbox and its relay as they were. */
export async function requireProjectEgress(
  options: {
    projectEgress?: ProjectEgressLifecycle | undefined;
    sandboxCapAdd?: readonly string[] | undefined;
    sandboxAllowPrivilegeEscalation?: boolean | undefined;
  },
  failure: (message: string, cause?: unknown) => Error,
): Promise<ProjectEgressLifecycle> {
  const egress = options.projectEgress;
  if (egress === undefined)
    throw failure('Network protection is on, but this host has no egress service');
  if (options.sandboxCapAdd?.length || options.sandboxAllowPrivilegeEscalation === true)
    throw failure('Network protection requires the isolated runtime without added privileges');
  try {
    await egress.awaitReady();
  } catch (error) {
    throw failure(error instanceof Error ? error.message : String(error), error);
  }
  return egress;
}

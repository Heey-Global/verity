import { createHash } from 'node:crypto';

import { PROJECT_RUNSC_RUNTIME } from './gvisor-runtime-config.js';
import dockerDefaultProfile from './seccomp/docker-default.json' with { type: 'json' };

/**
 * The seccomp profile of a project Sandbox under `runsc-project`.
 *
 * From gVisor release-20261123.1 on, runsc enforces the container's OCI seccomp profile inside
 * the sandbox (`--oci-seccomp` is on by default). Before, it ignored the profile. Without a
 * profile of its own, a Sandbox gets Docker's default, and that default allows `unshare`,
 * `mount` and `umount2` only to a container holding CAP_SYS_ADMIN. It refuses `pivot_root`
 * outright. A project Sandbox never holds CAP_SYS_ADMIN, so `verity-script-sandbox` failed on
 * its first namespace call. The supervisor and spawn broker run every agent and entry script
 * through that helper, so no agent could start ("unshare user namespace: Operation not
 * permitted").
 *
 * gVisor's Sentry implements these calls itself. User and mount namespaces created inside the
 * sandbox are Sentry objects, and runsc's own host filters do not change. The OCI profile
 * narrows what the workload may ask of the Sentry, so it stays a useful extra boundary. This
 * profile therefore keeps Docker's default and widens it only by the namespace calls the helper
 * makes, for this runtime only. A runc Sandbox keeps Docker's own default, because there these
 * calls would reach the host kernel.
 *
 * `seccomp/docker-default.json` is Moby's default profile, vendored unchanged apart from
 * formatting; {@link DOCKER_DEFAULT_SECCOMP_SOURCE} names its origin. It is vendored rather than
 * taken from the daemon because Docker offers no way to extend its built-in profile: passing any
 * profile replaces the built-in one.
 */
export const DOCKER_DEFAULT_SECCOMP_SOURCE = {
  repository: 'https://github.com/moby/moby',
  tag: 'docker-v29.10.1',
  path: 'vendor/github.com/moby/profiles/seccomp/default.json',
  /** SHA-256 of `JSON.stringify` of the parsed upstream file, so reformatting does not matter. */
  canonicalSha256: '3e30a4b18c1cab37399d130ba2abfbaa15827f1db45c451253314c635f57907d',
} as const;

/**
 * Calls `verity-script-sandbox` makes to build its namespace sandbox, as Docker's profile names
 * them. `project-sandbox-seccomp.test.ts` reads them out of the helper's C source, so a new
 * namespace call there fails the build instead of failing every agent turn under gVisor.
 */
export const SCRIPT_SANDBOX_NAMESPACE_SYSCALLS = [
  'mount',
  'pivot_root',
  'umount2',
  'unshare',
] as const;

/** Container label recording which profile a Sandbox was created with. */
export const SANDBOX_SECCOMP_PROFILE_LABEL = 'verity.sandbox-seccomp-profile';

interface SeccompRule {
  names: string[];
  action: string;
  comment?: string;
  [key: string]: unknown;
}

interface SeccompProfile {
  defaultAction: string;
  syscalls: SeccompRule[];
  [key: string]: unknown;
}

function buildProfile(): SeccompProfile {
  const base = structuredClone(dockerDefaultProfile) as unknown as SeccompProfile;
  return {
    ...base,
    syscalls: [
      ...base.syscalls,
      {
        names: [...SCRIPT_SANDBOX_NAMESPACE_SYSCALLS],
        action: 'SCMP_ACT_ALLOW',
        comment:
          'Verity: verity-script-sandbox builds its isolation from user and mount namespaces. ' +
          "Only applied under runsc-project, where gVisor's Sentry implements these calls.",
      },
    ],
  };
}

const PROFILE_JSON = JSON.stringify(buildProfile());

/** The profile as Docker's API takes it in `HostConfig.SecurityOpt` (`seccomp=<JSON>`). */
export function projectSandboxSeccompProfileJson(): string {
  return PROFILE_JSON;
}

/** A short, stable identity of the current profile, stored as {@link SANDBOX_SECCOMP_PROFILE_LABEL}. */
export const SANDBOX_SECCOMP_PROFILE_ID = createHash('sha256')
  .update(PROFILE_JSON)
  .digest('hex')
  .slice(0, 16);

/**
 * What a project Sandbox under `runtime` adds to its container spec: the profile as a
 * `SecurityOpt` entry (Docker's API takes the JSON itself, `seccomp=<JSON>`) and the label
 * recording it. Nothing for any other runtime, which keeps Docker's own default.
 */
export function sandboxSeccompFor(runtime: string | undefined): {
  securityOpt: string[];
  labels: Record<string, string>;
} {
  if (runtime !== PROJECT_RUNSC_RUNTIME) return { securityOpt: [], labels: {} };
  return {
    securityOpt: [`seccomp=${PROFILE_JSON}`],
    labels: { [SANDBOX_SECCOMP_PROFILE_LABEL]: SANDBOX_SECCOMP_PROFILE_ID },
  };
}

/**
 * Can this container start an agent as far as its seccomp profile goes? A `runsc-project`
 * container must carry the current profile's label; anything else keeps Docker's default and
 * needs none. Every path that reuses an existing Sandbox asks this, so a Sandbox created before
 * the profile existed or changed is recreated rather than kept.
 */
export function carriesCurrentSeccompProfile(container: {
  runtime?: string | undefined;
  labels?: Record<string, string> | undefined;
}): boolean {
  return (
    container.runtime !== PROJECT_RUNSC_RUNTIME ||
    container.labels?.[SANDBOX_SECCOMP_PROFILE_LABEL] === SANDBOX_SECCOMP_PROFILE_ID
  );
}

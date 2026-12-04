import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { PROJECT_RUNSC_RUNTIME } from './gvisor-runtime-config.js';
import {
  DOCKER_DEFAULT_SECCOMP_SOURCE,
  projectSandboxSeccompProfileJson,
  SANDBOX_SECCOMP_PROFILE_ID,
  SANDBOX_SECCOMP_PROFILE_LABEL,
  sandboxSeccompFor,
  SCRIPT_SANDBOX_NAMESPACE_SYSCALLS,
} from './project-sandbox-seccomp.js';
import { RUNNER_BROKER_CAPABILITIES } from './provisioner.js';

interface Rule {
  names: string[];
  action: string;
  args?: unknown[];
  includes?: { caps?: string[]; arches?: string[]; minKernel?: string };
  excludes?: { caps?: string[]; arches?: string[] };
}
interface Profile {
  defaultAction: string;
  syscalls: Rule[];
}

const HELPER_SOURCE = new URL(
  '../../../features/verity-sandbox-toolkit/bin/verity-script-sandbox.c',
  import.meta.url,
);
const VENDORED = new URL('./seccomp/docker-default.json', import.meta.url);

const dockerDefault = JSON.parse(readFileSync(VENDORED, 'utf8')) as Profile;
const projectProfile = JSON.parse(projectSandboxSeccompProfileJson()) as Profile;
/** Capabilities a project Sandbox runs with: the Runner's broker set, nothing else. */
const SANDBOX_CAPS = new Set(RUNNER_BROKER_CAPABILITIES.map((cap) => `CAP_${cap}`));

/** Does Docker put an ALLOW for `name` into the filter of an amd64 container holding
 *  {@link SANDBOX_CAPS}? Mirrors how Docker resolves `includes` and `excludes`. An
 *  argument-conditional rule counts: the helper's own calls (a plain fork, an AF_UNIX
 *  socketpair) are what those conditions exist to let through. */
function allowedFor(profile: Profile, name: string): boolean {
  return profile.syscalls.some((rule) => {
    if (rule.action !== 'SCMP_ACT_ALLOW' || !rule.names.includes(name)) return false;
    const inc = rule.includes ?? {};
    if (inc.caps !== undefined && !inc.caps.every((cap) => SANDBOX_CAPS.has(cap))) return false;
    if (inc.arches !== undefined && !inc.arches.includes('amd64')) return false;
    const exc = rule.excludes ?? {};
    if (exc.caps?.some((cap) => SANDBOX_CAPS.has(cap)) === true) return false;
    if (exc.arches?.includes('amd64') === true) return false;
    return true;
  });
}

/** Every syscall the helper's C source makes, by Docker's names: direct libc wrappers
 *  that share a syscall's name, and `syscall(SYS_x, …)`. Identifiers that name no
 *  syscall Docker knows (and no `SYS_` constant) are the helper's own functions. */
function helperSyscalls(): string[] {
  const source = readFileSync(HELPER_SOURCE, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const known = new Set(dockerDefault.syscalls.flatMap((rule) => rule.names));
  const called = new Set<string>();
  for (const [, name] of source.matchAll(/\bSYS_([a-z0-9_]+)\b/g)) called.add(name!);
  for (const [, name] of source.matchAll(/\b([a-z_][a-z0-9_]*)\s*\(/g))
    if (known.has(name!)) called.add(name!);
  return [...called].sort();
}

describe('project Sandbox seccomp profile', () => {
  it('vendors Docker’s default profile unchanged', () => {
    // Reformatting is fine; any edit to a rule is not. Refresh it from the source named
    // in DOCKER_DEFAULT_SECCOMP_SOURCE and update the hash, never hand-edit the file.
    const canonical = createHash('sha256').update(JSON.stringify(dockerDefault)).digest('hex');
    expect(canonical).toBe(DOCKER_DEFAULT_SECCOMP_SOURCE.canonicalSha256);
  });

  // The v4.115.0 outage: gVisor began enforcing Docker's default inside the sandbox, and
  // the helper's first namespace call failed with EPERM in every Sandbox. A new call in the
  // helper that the profile refuses would bring that back without failing any other test.
  it('allows every syscall verity-script-sandbox makes, with only the Sandbox capabilities', () => {
    const calls = helperSyscalls();
    expect(calls).toEqual(expect.arrayContaining(['mount', 'pivot_root', 'unshare']));
    expect(calls.filter((name) => !allowedFor(projectProfile, name))).toEqual([]);
  });

  it('widens Docker’s default by exactly the helper calls it refuses', () => {
    const refusedByDocker = helperSyscalls().filter((name) => !allowedFor(dockerDefault, name));
    expect([...SCRIPT_SANDBOX_NAMESPACE_SYSCALLS].sort()).toEqual(refusedByDocker);
    expect(projectProfile.syscalls.slice(0, -1)).toEqual(dockerDefault.syscalls);
    expect(projectProfile.syscalls.at(-1)).toMatchObject({
      names: [...SCRIPT_SANDBOX_NAMESPACE_SYSCALLS],
      action: 'SCMP_ACT_ALLOW',
    });
    expect(projectProfile.syscalls.at(-1)).not.toHaveProperty('includes');
    expect(projectProfile.defaultAction).toBe(dockerDefault.defaultAction);
  });

  it('keeps refusing namespace-adjacent calls the helper does not make', () => {
    for (const name of ['setns', 'bpf', 'sethostname', 'open_tree', 'move_mount', 'fsopen'])
      expect(allowedFor(projectProfile, name), name).toBe(false);
  });

  it('applies only to the gVisor project runtime', () => {
    const gvisor = sandboxSeccompFor(PROJECT_RUNSC_RUNTIME);
    expect(gvisor.securityOpt).toEqual([`seccomp=${projectSandboxSeccompProfileJson()}`]);
    expect(gvisor.labels).toEqual({ [SANDBOX_SECCOMP_PROFILE_LABEL]: SANDBOX_SECCOMP_PROFILE_ID });
    // Under runc these calls would reach the host kernel; Docker's own default stays.
    expect(sandboxSeccompFor(undefined)).toEqual({ securityOpt: [], labels: {} });
    expect(sandboxSeccompFor('runc')).toEqual({ securityOpt: [], labels: {} });
  });
});

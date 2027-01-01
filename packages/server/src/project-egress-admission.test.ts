import { expect, it, vi } from 'vitest';
import type { EgressPolicy } from '@verity/store';
import { createProjectEgressAdmission } from './project-egress-admission.js';

function fixture() {
  const binding = {
    projectId: 'project',
    generation: 'generation',
    containerId: 'a'.repeat(64),
    networkId: 'b'.repeat(64),
    endpointId: 'c'.repeat(64),
    bridge: 've-project',
    ipv4: '172.30.1.2',
    ipv6: 'fd42::2',
  };
  let policy: EgressPolicy = {
    revision: 1,
    requests: {},
    grants: [
      {
        id: 'grant',
        target: { host: 'downloads.example.com', protocol: 'tcp', port: 443 },
        approvedBy: 'manager',
        approvedAt: 0,
        expiresAt: 10000,
      },
    ],
  };
  const events: string[] = [];
  const store = {
    readForAdmission: vi.fn(async (projectId: string, revision?: number) => {
      events.push('read');
      if (
        projectId !== binding.projectId ||
        (revision !== undefined && revision !== policy.revision)
      )
        throw new Error('stale authority');
      return structuredClone(policy);
    }),
  };
  const dependencies = {
    deadline: {
      prepare: vi.fn(async () => undefined),
      revoke: vi.fn(async () => {
        events.push('revoke');
      }),
      arm: vi.fn(async () => undefined),
      clock: vi.fn(async () => ({
        bootId: 'c5bc8433-b1ee-424e-94fe-fb91b0f77f69',
        realNs: '1000000000',
        bootBeforeNs: '1000000000',
        bootAfterNs: '1000000000',
      })),
    },
    inspect: vi.fn(async () => ({ ...binding })),
    directTargetAllowed: vi.fn(async () => true),
    destinationAllowed: vi.fn<(address: string) => Promise<boolean>>(async () => true),
    resolve: vi.fn(async () => ({ addresses: ['8.8.8.8'], expiresAt: 30000 })),
    apply: vi.fn(async (script: string) => {
      events.push(script.includes('elements =') ? 'allow' : 'deny');
    }),
    now: () => 1000,
  };
  return {
    binding,
    store,
    dependencies,
    events,
    admission: createProjectEgressAdmission({
      binding,
      store,
      dependencies,
    }),
    setPolicy: (value: EgressPolicy) => {
      policy = value;
    },
  };
}

it('loads durable policy after denial and rechecks the revision before admission', async () => {
  const f = fixture();
  await f.admission.prepare();
  f.events.length = 0;
  await f.admission.refresh();
  expect(f.events.slice(0, 3)).toEqual(['revoke', 'deny', 'read']);
  expect(f.store.readForAdmission.mock.calls).toEqual([
    ['project'],
    ['project', 1],
    ['project', 1],
    ['project', 1],
    ['project', 1],
  ]);
  expect(f.events).toContain('allow');
  expect(f.dependencies.deadline.arm).toHaveBeenCalledOnce();
});

it('closes existing access when the store fails', async () => {
  const f = fixture();
  await f.admission.prepare();
  await f.admission.refresh();
  f.store.readForAdmission.mockRejectedValue(new Error('forbidden'));
  await expect(f.admission.refresh()).rejects.toThrow('forbidden');
  expect(f.dependencies.apply.mock.calls.at(-1)![0]).not.toContain('elements =');
});

it('does not read or admit replacement authority when revocation fails', async () => {
  const f = fixture();
  await f.admission.prepare();
  f.dependencies.deadline.revoke.mockRejectedValue(new Error('guard unavailable'));
  await expect(f.admission.refresh()).rejects.toThrow('guard unavailable');
  expect(f.store.readForAdmission).not.toHaveBeenCalled();
  expect(f.dependencies.deadline.arm).not.toHaveBeenCalled();
  expect(f.dependencies.apply.mock.calls.at(-1)![0]).not.toContain('elements =');
});

it.each([1, 2, 3, 4, 5])(
  'invalidates a refresh paused at authority read %i before completing a concurrent revoke',
  async (pauseAt) => {
    const f = fixture();
    await f.admission.prepare();
    const policy = await f.store.readForAdmission('project');
    let release!: () => void;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const reading = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let reads = 0;
    f.store.readForAdmission.mockImplementation(async () => {
      if (++reads === pauseAt) {
        entered();
        await paused;
      }
      return policy;
    });
    const refreshing = f.admission.refresh();
    const rejected = expect(refreshing).rejects.toThrow(/superseded|authority changed/u);
    await reading;
    const revoked = f.admission.revoke();
    release();
    await rejected;
    await revoked;
    expect(f.dependencies.deadline.arm).toHaveBeenCalledTimes(pauseAt === 5 ? 1 : 0);
    expect(f.dependencies.apply.mock.calls.at(-1)![0]).not.toContain('elements =');
    await f.admission.refresh();
    expect(f.dependencies.deadline.arm).toHaveBeenCalledTimes(pauseAt === 5 ? 2 : 1);
  },
);

it('does not arm a kernel transaction invalidated while it was pending', async () => {
  const f = fixture();
  await f.admission.prepare();
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const applying = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.dependencies.apply.mockImplementation(async (script) => {
    if (script.includes('elements =')) {
      entered();
      await paused;
    }
  });
  const refreshing = f.admission.refresh();
  const rejected = expect(refreshing).rejects.toThrow('authority changed');
  await applying;
  const revoked = f.admission.revoke();
  release();
  await rejected;
  await revoked;
  expect(f.dependencies.deadline.arm).not.toHaveBeenCalled();
  expect(f.dependencies.apply.mock.calls.at(-1)![0]).not.toContain('elements =');
});

it('restores denial if lifecycle authority changes during guard acknowledgement', async () => {
  const f = fixture();
  await f.admission.prepare();
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const arming = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.dependencies.deadline.arm.mockImplementationOnce(async () => {
    entered();
    await paused;
  });
  const refreshing = f.admission.refresh();
  const rejected = expect(refreshing).rejects.toThrow('authority changed');
  await arming;
  const revoked = f.admission.revoke();
  release();
  await rejected;
  await revoked;
  expect(f.dependencies.apply.mock.calls.at(-1)![0]).not.toContain('elements =');
});

it('rejects policy changes during DNS work and keeps the generation denied', async () => {
  const f = fixture();
  await f.admission.prepare();
  f.dependencies.resolve.mockImplementation(async () => {
    f.setPolicy({ revision: 2, requests: {}, grants: [] });
    return { addresses: ['8.8.8.8'], expiresAt: 30000 };
  });
  await expect(f.admission.refresh()).rejects.toThrow('stale');
  expect(f.dependencies.deadline.arm).not.toHaveBeenCalled();
  expect(f.dependencies.apply.mock.calls.at(-1)![0]).not.toContain('elements =');
});

it('rejects same-revision grant tampering and does not reactivate a retired generation', async () => {
  const f = fixture();
  await f.admission.prepare();
  f.dependencies.resolve.mockImplementation(async () => {
    f.setPolicy({ revision: 1, requests: {}, grants: [] });
    return { addresses: ['8.8.8.8'], expiresAt: 30000 };
  });
  await expect(f.admission.refresh()).rejects.toThrow('authority changed');
  expect(f.dependencies.deadline.arm).not.toHaveBeenCalled();
  await f.admission.retire();
  await expect(f.admission.refresh()).rejects.toThrow('Inactive');
});

it('admits host-owned system targets beside project grants without breaking currency checks', async () => {
  const f = fixture();
  const admission = createProjectEgressAdmission({
    binding: f.binding,
    store: f.store,
    systemTargets: [{ host: 'mcp.exa.ai', protocol: 'tcp', port: 443 }],
    dependencies: f.dependencies,
  });
  // The project inventory refuses exa.ai; only the host-owned grant id is exempt.
  f.dependencies.directTargetAllowed.mockImplementation(
    async (...args: unknown[]) => args[0] !== 'mcp.exa.ai',
  );
  await admission.prepare();
  await admission.refresh();
  expect(f.dependencies.resolve.mock.calls.map((call) => (call as unknown[])[0]).sort()).toEqual([
    'downloads.example.com',
    'mcp.exa.ai',
  ]);
  expect(f.dependencies.deadline.arm).toHaveBeenCalledOnce();
  expect(admission.admitted('mcp.exa.ai')?.addresses).toEqual(['8.8.8.8']);
  // A persisted grant claiming a system id is dropped, not exempted.
  f.setPolicy({
    revision: 2,
    requests: {},
    grants: [
      {
        id: 'system:tcp:evil.example.com:443',
        target: { host: 'evil.example.com', protocol: 'tcp', port: 443 },
        approvedBy: 'manager',
        approvedAt: 0,
        expiresAt: null,
      },
    ],
  });
  await admission.refresh();
  expect(admission.admitted('mcp.exa.ai')?.addresses).toEqual(['8.8.8.8']);
  expect(admission.admitted('downloads.example.com')).toBeUndefined();
  expect(admission.admitted('evil.example.com')).toBeUndefined();
  expect(f.dependencies.resolve).not.toHaveBeenCalledWith('evil.example.com');
});

it('closes only the destination that fails, never the other grants', async () => {
  const f = fixture();
  const reportExclusion = vi.fn();
  const other = { host: 'other.example.com', protocol: 'tcp' as const, port: 443 };
  const policy = await f.store.readForAdmission('project');
  f.setPolicy({
    ...policy,
    grants: [...policy.grants, { ...policy.grants[0]!, id: 'b', target: other }],
  });
  const admission = createProjectEgressAdmission({
    binding: f.binding,
    store: f.store,
    systemTargets: [{ host: 'mcp.exa.ai', protocol: 'tcp', port: 443 }],
    dependencies: { ...f.dependencies, reportExclusion },
  });
  let down = ['mcp.exa.ai'];
  f.dependencies.resolve.mockImplementation(async (...args: unknown[]) => {
    if (down.includes(args[0] as string)) throw new Error('DNS outage');
    return { addresses: ['8.8.8.8'], expiresAt: 30000 };
  });
  await admission.prepare();
  await admission.refresh();
  expect(admission.admitted('downloads.example.com')?.addresses).toEqual(['8.8.8.8']);
  expect(admission.admitted('mcp.exa.ai')).toBeUndefined();
  // A lasting failure is reported once, not four times a second.
  await admission.refresh();
  expect(reportExclusion).toHaveBeenCalledOnce();
  // Nor is a destination another grant opens: an old project rule for a system target.
  down = [];
  const exa = { host: 'mcp.exa.ai', protocol: 'tcp' as const, port: 443 };
  f.dependencies.directTargetAllowed.mockImplementation(
    async (...args: unknown[]) => args[0] !== exa.host,
  );
  const stored = await f.store.readForAdmission('project');
  f.setPolicy({
    ...stored,
    revision: 2,
    grants: [{ ...stored.grants[0]!, id: 'old', target: exa }, ...stored.grants],
  });
  await admission.refresh();
  await admission.refresh();
  expect(admission.destination(exa)).toBe('active');
  expect(reportExclusion).toHaveBeenCalledOnce();
  down = ['downloads.example.com'];
  await admission.refresh();
  expect(admission.admitted('other.example.com')?.addresses).toEqual(['8.8.8.8']);
  expect(admission.admitted('downloads.example.com')).toBeUndefined();
  expect(admission.destination(other)).toBe('active');
  expect(admission.destination({ ...other, host: 'downloads.example.com' })).toBe('dns_failed');
  expect(admission.grantedName('downloads.example.com')).toBe('unavailable');
  expect(admission.destination({ ...other, port: 80 })).toBeUndefined();
});

it('applies temporary authority only to its original sandbox generation', async () => {
  const f = fixture();
  const policy = await f.store.readForAdmission('project');
  const grant = { ...policy.grants[0]!, expiresAt: 0 };
  f.setPolicy({
    ...policy,
    grants: [{ ...grant, lifetime: { sessionId: 's1', sandboxGeneration: 'previous' } }],
  });
  await f.admission.prepare();
  await f.admission.refresh();
  expect(f.admission.admitted(grant.target.host)).toBeUndefined();
  f.setPolicy({
    ...policy,
    revision: policy.revision + 1,
    grants: [{ ...grant, lifetime: { sessionId: 's1', sandboxGeneration: f.binding.generation } }],
  });
  await f.admission.refresh();
  expect(f.admission.admitted(grant.target.host)?.addresses).toEqual(['8.8.8.8']);
});

it('admits nothing for a blocked host, even when a live grant for it survived', async () => {
  // Blocking revokes the host's grants in the same write. Enforcement must not depend on
  // that: a grant stored by an older Server or restored from a backup stays refused.
  const f = fixture();
  const policy = await f.store.readForAdmission('project');
  const host = policy.grants[0]!.target.host;
  await f.admission.prepare();
  await f.admission.refresh();
  expect(f.admission.admitted(host)?.addresses).toEqual(['8.8.8.8']);
  f.setPolicy({
    ...policy,
    revision: policy.revision + 1,
    blockedHosts: { [host]: { blockedBy: 'manager', blockedAt: 1 } },
  });
  await f.admission.refresh();
  expect(f.admission.admitted(host)).toBeUndefined();
});

// Both kinds of rule share one list. A local one the fence refuses would close every
// approved internet host of the project, and nothing would name the rule as the reason.
it('admits internet rules next to rules for local devices', async () => {
  const f = fixture();
  const rule = (id: string, host: string) => ({
    id,
    target: { host, protocol: 'tcp' as const, port: 445 },
    approvedBy: 'manager',
    approvedAt: 0,
    expiresAt: null,
  });
  f.setPolicy({
    revision: 1,
    requests: {},
    grants: [rule('nas', '100.101.20.7'), rule('lan', 'fd77::10'), rule('public', '8.8.4.4')],
  });
  await f.admission.prepare();
  await f.admission.refresh();
  const script = f.dependencies.apply.mock.calls.map(([text]) => text).join('\n');
  expect(script).toContain('8.8.4.4');
  expect(script).not.toContain('100.101.20.7');
});

it('leaves out a rule for the host itself without closing the project', async () => {
  const f = fixture();
  const rule = (id: string, host: string) => ({
    id,
    target: { host, protocol: 'tcp' as const, port: 443 },
    approvedBy: 'manager',
    approvedAt: 0,
    expiresAt: null,
  });
  f.dependencies.destinationAllowed.mockImplementation(async (address) => address !== '9.9.9.9');
  f.setPolicy({
    revision: 1,
    requests: {},
    grants: [rule('host', '9.9.9.9'), rule('public', '8.8.4.4')],
  });
  await f.admission.prepare();
  await f.admission.refresh();
  const script = f.dependencies.apply.mock.calls.map(([text]) => text).join('\n');
  expect(script).toContain('8.8.4.4');
  expect(script).not.toContain('9.9.9.9');
});

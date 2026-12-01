import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';

import type { ContainerInspect, ContainerSpec } from './docker.js';
import type { ProjectRecord } from '@verity/store';
import { createGhTokenCapabilityRegistry } from './github-token-broker.js';
import {
  projectSandboxSeccompProfileJson,
  SANDBOX_SECCOMP_PROFILE_ID,
  SANDBOX_SECCOMP_PROFILE_LABEL,
} from './project-sandbox-seccomp.js';
import {
  createProvisioner,
  defaultProjectRelay,
  fakeDocker,
  fakeGit,
} from './provisioner.test-helper.js';
import { sandboxSleepCompatibilityFingerprint } from './provisioner.js';
import {
  CONTAINER_GENERATION_LABEL,
  ENV_DRIFT_RECREATES_PER_TICK,
  PROJECT_ID_LABEL,
} from './project-relay-migration.js';
import { projectNetworkName } from './sandbox-identity.js';

let ctx: TestDb;

beforeAll(async () => {
  ctx = await createTestDb();
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await truncateAll(ctx.db);
});

async function provisionedSpec(
  sandboxRuntime: 'runsc-project' | undefined,
): Promise<ContainerSpec> {
  const root = mkdtempSync(join(tmpdir(), 'verity-seccomp-clone-'));
  const secretRoot = mkdtempSync(join(tmpdir(), 'verity-seccomp-secret-'));
  try {
    const id = randomUUID();
    await ctx.store.upsertProject({
      id,
      owner: 'example-org',
      repo: 'example-repo',
      containerName: 'dev-example-org-example-repo',
      state: 'absent',
    });
    const { runner: git } = fakeGit([{ match: /\bclone\b/ }, { match: /remote set-url/ }]);
    const { client: docker, calls } = fakeDocker({
      // The relay, as Docker reports it on the project network.
      inspectContainer: vi.fn(async (name: string) => ({
        id: name,
        running: true,
        networks: { [projectNetworkName(id)]: { ipAddress: '172.30.0.2' } },
      })),
    });
    const capabilities = createGhTokenCapabilityRegistry(ctx.db);
    const provisioner = createProvisioner({
      store: ctx.store,
      db: ctx.db,
      docker,
      defaultImageRef: 'default',
      hostCloneRoot: root,
      gitSecretRoot: secretRoot,
      dataVolumeRoot: root,
      ghTokenCapabilities: capabilities,
      ...(sandboxRuntime !== undefined
        ? { sandboxRuntime, verifySandboxRuntime: async () => {} }
        : {}),
      projectRelay: {
        async start(binding) {
          return {
            identity: {
              projectId: binding.projectId,
              userId: binding.userId,
              projectDefault: binding.projectDefault,
              containerGeneration: binding.containerGeneration,
            },
            signingCapability: 'test-signing-capability',
            githubCapability: await capabilities.issue({
              projectId: binding.projectId,
              userId: binding.userId,
              forgeConnectionId: null,
              owner: 'example-org',
              repo: 'example-repo',
              containerGeneration: binding.containerGeneration,
            }),
          };
        },
        async stop() {},
        brokerUrl: () => 'http://relay:8080',
        claudeGatewayUrl: () => 'https://relay:8443',
      },
      projectTokenMint: async () => 'server-side-token',
      git,
      isDirectory: () => false,
    });
    await provisioner.provision(id);
    const spec = calls
      .filter((call) => call.method === 'createContainer')
      .map((call) => call.payload as ContainerSpec)
      .at(-1);
    expect(spec).toBeDefined();
    return spec!;
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(secretRoot, { recursive: true, force: true });
  }
}

describe('project Sandbox seccomp profile', () => {
  // Without it, runsc (release-20261123.1 and later) enforces Docker's default inside
  // the Sandbox and no agent can start: the script sandbox helper's unshare is refused.
  it('creates a gVisor Sandbox with the Verity profile and records which one', async () => {
    const spec = await provisionedSpec('runsc-project');
    expect(spec.runtime).toBe('runsc-project');
    expect(spec.securityOpt).toEqual([
      'no-new-privileges=true',
      `seccomp=${projectSandboxSeccompProfileJson()}`,
    ]);
    expect(spec.labels?.[SANDBOX_SECCOMP_PROFILE_LABEL]).toBe(SANDBOX_SECCOMP_PROFILE_ID);
  });

  it('leaves a runc Sandbox on Docker’s default profile', async () => {
    const spec = await provisionedSpec(undefined);
    expect(spec.runtime).toBeUndefined();
    expect(spec.securityOpt).toEqual(['no-new-privileges=true']);
    expect(spec.labels).not.toHaveProperty(SANDBOX_SECCOMP_PROFILE_LABEL);
  });

  // A person's own sandbox is reused while its relay is healthy, outside the reconciler,
  // and nothing here knows whether its owner is working in it. One whose profile refuses
  // script isolation fails every turn and is rebuilt; one that merely predates the
  // current profile still works and keeps running until its next start.
  it.each([
    ['rebuilds a broken', false, false],
    ['keeps a stale but working', false, true],
    ['keeps a current', true, false],
  ] as const)('%s personal gVisor sandbox', async (_, current, isolation) => {
    const root = mkdtempSync(join(tmpdir(), 'verity-seccomp-personal-'));
    try {
      const id = randomUUID();
      await ctx.store.upsertProject({
        id,
        owner: 'example-org',
        repo: 'example-repo',
        containerName: 'dev-example-org-example-repo',
        state: 'absent',
      });
      await ctx.db
        .insertInto('users')
        .values({ id: 'lena', role: 'member', status: 'active' })
        .onConflict((conflict) => conflict.column('id').doNothing())
        .execute();
      const { runner: git } = fakeGit([{ match: /\bclone\b/ }, { match: /remote set-url/ }]);
      const created = new Map<string, ContainerSpec>();
      const { client: docker, calls } = fakeDocker({
        createContainer: vi.fn(async (spec: ContainerSpec) => {
          calls.push({ method: 'createContainer', payload: spec });
          created.set(spec.name, spec);
          return { id: spec.name, warnings: [] };
        }),
        inspectContainer: vi.fn(async (container: string) => {
          const labels = { ...(created.get(container)?.labels ?? {}) };
          if (!current) delete labels[SANDBOX_SECCOMP_PROFILE_LABEL];
          return {
            id: container,
            running: true,
            runtime: 'runsc-project',
            labels,
            // The relay, on whichever sandbox network it serves.
            networks: Object.fromEntries(
              [projectNetworkName(id), ...calls.filter((c) => c.method === 'ensureNetwork')]
                .map((entry) => (typeof entry === 'string' ? entry : (entry.payload as string)))
                .map((name) => [name, { ipAddress: '172.30.0.2' }]),
            ),
          };
        }),
      });
      const capabilities = createGhTokenCapabilityRegistry(ctx.db);
      const provisioner = createProvisioner({
        store: ctx.store,
        db: ctx.db,
        docker,
        defaultImageRef: 'default',
        hostCloneRoot: root,
        gitSecretRoot: join(root, 'secrets'),
        dataVolumeRoot: root,
        ghTokenCapabilities: capabilities,
        sandboxRuntime: 'runsc-project',
        verifySandboxRuntime: async () => {},
        projectRelay: {
          async start(binding) {
            return {
              identity: {
                projectId: binding.projectId,
                userId: binding.userId,
                projectDefault: binding.projectDefault,
                containerGeneration: binding.containerGeneration,
              },
              signingCapability: 'test-signing-capability',
              githubCapability: await capabilities.issue({
                projectId: binding.projectId,
                userId: binding.userId,
                forgeConnectionId: null,
                owner: 'example-org',
                repo: 'example-repo',
                containerGeneration: binding.containerGeneration,
              }),
            };
          },
          async stop() {},
          isHealthy: async () => true,
          brokerUrl: () => 'http://relay:8080',
          claudeGatewayUrl: () => 'https://relay:8443',
        },
        projectTokenMint: async () => 'server-side-token',
        git,
        isDirectory: () => false,
        supervisorScriptIsolation: async () => isolation,
      });
      await provisioner.provision(id);
      await provisioner.ensurePersonalSandbox(id, 'lena');
      const before = calls.length;
      await provisioner.ensurePersonalSandbox(id, 'lena');
      const rebuilt = calls.slice(before).some((call) => call.method === 'createContainer');
      expect(rebuilt).toBe(!current && !isolation);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // A sleeping Sandbox resumes as it was created. One from before the profile would
  // wake into the same EPERM on the waking turn's first agent start.
  it.each([
    ['replaces', false],
    ['wakes', true],
  ] as const)('%s a retained gVisor Sandbox by its profile label', async (_, current) => {
    const id = randomUUID();
    await ctx.store.upsertProject({
      id,
      owner: 'example-org',
      repo: 'example-repo',
      containerName: 'dev-example-org-example-repo',
      state: 'active',
    });
    const retained = {
      id: 'container-1',
      running: false,
      runtime: 'runsc-project',
      networks: { [projectNetworkName(id)]: {} },
      labels: {
        [PROJECT_ID_LABEL]: id,
        [CONTAINER_GENERATION_LABEL]: 'generation-1',
        ...(current ? { [SANDBOX_SECCOMP_PROFILE_LABEL]: SANDBOX_SECCOMP_PROFILE_ID } : {}),
      },
    };
    await ctx.store.updateProjectSleepState(id, 'sleeping', {
      sleepCompatibilityFingerprint: sandboxSleepCompatibilityFingerprint({
        ...retained,
        running: true,
      }),
      sleepingSince: new Date(),
      wakeStartedAt: null,
    });
    const { client: docker } = fakeDocker({
      inspectContainer: vi
        .fn()
        .mockResolvedValueOnce(retained)
        .mockResolvedValue({ ...retained, running: true }),
    });
    const relay = defaultProjectRelay();
    relay.reactivate = async () => ({
      identity: {
        projectId: id,
        userId: '00000000-0000-4000-8000-000000000001',
        projectDefault: true,
        containerGeneration: 'generation-1',
      },
      signingCapability: 'fresh-signing',
      githubCapability: 'fresh-github',
    });
    const provisioner = createProvisioner({
      store: ctx.store,
      db: ctx.db,
      docker,
      projectTokenMint: async () => undefined,
      defaultImageRef: 'sandbox:test',
      hostCloneRoot: '/work',
      projectRelay: relay,
    });
    provisioner.attachProjectBusyProbe(async () => false);
    const replace = vi.spyOn(provisioner, 'recreateContainer').mockImplementation(async () => {
      await ctx.store.updateProjectState(id, 'active');
      return (await ctx.store.getProject(id))!;
    });

    await provisioner.ensureProjectSandboxAwake(id, new Set(['s1']));

    if (current) expect(replace).not.toHaveBeenCalled();
    else
      expect(replace).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ initiator: { kind: 'system', trigger: 'sandbox_wake' } }),
      );
  });

  // A profile change reaches every gVisor Sandbox at once. While they still work, a
  // fleet-wide rebuild in one tick is the repair arriving as an outage; while they
  // cannot start an agent, holding any of them back keeps that project down.
  it.each([
    ['stale', true, ENV_DRIFT_RECREATES_PER_TICK],
    ['broken', false, ENV_DRIFT_RECREATES_PER_TICK + 3],
  ] as const)('recreates %s gVisor Sandboxes %#', async (_, isolation, expected) => {
    const projects: ProjectRecord[] = [];
    const containers = new Map<string, ContainerInspect>();
    for (let index = 0; index < ENV_DRIFT_RECREATES_PER_TICK + 3; index++) {
      const project = await ctx.store.upsertProject({
        id: `seccomp-fleet-${String(index)}`,
        owner: 'example-org',
        repo: `fleet-${String(index)}`,
        containerName: `dev-seccomp-fleet-${String(index)}`,
        state: 'active',
      });
      projects.push(project);
      containers.set(project.containerName, {
        id: `cid-${project.id}`,
        running: true,
        runtime: 'runsc-project',
        labels: { [PROJECT_ID_LABEL]: project.id, [CONTAINER_GENERATION_LABEL]: 'gen-1' },
        networks: { [projectNetworkName(project.id)]: {} },
      });
    }
    const { client: docker } = fakeDocker({
      inspectContainer: vi.fn(async (name: string) => containers.get(name)!),
    });
    const relay = defaultProjectRelay();
    relay.isHealthy = async () => true;
    const probe = vi.fn(async () => isolation);
    const provisioner = createProvisioner({
      store: ctx.store,
      db: ctx.db,
      docker,
      projectTokenMint: async () => 'tok',
      defaultImageRef: 'default',
      hostCloneRoot: '/srv/verity/workspaces',
      dataVolumeRoot: '/srv/verity',
      isDirectory: () => false,
      projectRelay: relay,
      supervisorScriptIsolation: probe,
    });
    provisioner.attachProjectBusyProbe(async () => false);
    const recreate = vi
      .spyOn(provisioner, 'recreateContainer')
      .mockImplementation(async (id: string) => projects.find((p) => p.id === id)!);

    await provisioner.reconcileRelays(projects, {});

    expect(recreate).toHaveBeenCalledTimes(expected);
    expect(probe).toHaveBeenCalledWith('/srv/verity/runners/seccomp-fleet-0');
  });
});

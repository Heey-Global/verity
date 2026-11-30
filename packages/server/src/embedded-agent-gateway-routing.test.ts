import { describe, expect, it, vi } from 'vitest';
import { DockerError, type ContainerInspect } from './docker.js';
import { AGENT_GATEWAY_PEER_FINGERPRINT_LABEL } from './agent-gateway-projection.js';
import { CONTAINER_GENERATION_LABEL } from './project-relay-migration.js';
import { CONTROL_PLANE_RUNNER_PROJECT_ID } from './embedded-support.js';
import { sandboxIdentity } from './sandbox-identity.js';
import {
  createEmbeddedAgentGatewayReadiness,
  createEmbeddedAgentGatewayRouting,
} from './embedded-agent-gateway-routing.js';

type Routing = Parameters<typeof createEmbeddedAgentGatewayRouting>[0];
const binding = (fingerprint256 = 'known', userId = 'person') => ({
  projectId: 'project',
  userId,
  fingerprint256,
});
const inspected: ContainerInspect = {
  id: 'container',
  running: true,
  labels: {
    [CONTAINER_GENERATION_LABEL]: 'generation',
    [AGENT_GATEWAY_PEER_FINGERPRINT_LABEL]: 'known',
  },
};
function fixture() {
  const state = { bindings: [binding()], bindingProjection: Promise.resolve() };
  const refreshRoutes = vi
    .fn<NonNullable<Parameters<typeof createEmbeddedAgentGatewayReadiness>[0]['refreshRoutes']>>()
    .mockResolvedValue(undefined);
  const readiness = createEmbeddedAgentGatewayReadiness({
    secretRoot: undefined,
    state,
    refreshRoutes,
  });
  const isHealthy = vi.fn<
    NonNullable<NonNullable<typeof readiness.projectRelayControlRef.current>['isHealthy']>
  >(async () => true);
  readiness.projectRelayControlRef.current = { isHealthy };
  const inspectContainer = vi.fn<(name: string) => Promise<ContainerInspect>>(
    async () => inspected,
  );
  let docker: Routing['getDocker'] extends () => infer T ? T : never;
  const project = { id: 'project', containerName: 'original' };
  const getProject = vi.fn<Routing['eventStore']['getProject']>();
  // Only the project identity fields are consumed by routing.
  getProject.mockResolvedValue(project as Awaited<ReturnType<typeof getProject>>);
  const projectDefault = vi.fn(async () => ({
    projectId: 'project',
    userId: 'default',
    projectDefault: true,
  }));
  const context: Routing = {
    config: {},
    agentGatewayUrl: new URL('https://gateway'),
    getDocker: () => docker,
    eventStore: {
      getProject,
      projectSandboxes: { projectDefault } as unknown as Routing['eventStore']['projectSandboxes'],
    },
    state,
    healthyRelayGeneration: readiness.healthyRelayGeneration,
  };
  const route = createEmbeddedAgentGatewayRouting(context);
  return {
    state,
    readiness,
    refreshRoutes,
    isHealthy,
    inspectContainer,
    getProject,
    projectDefault,
    context,
    route,
    project,
    activate: () => {
      docker = { inspectContainer };
    },
  };
}

describe('embedded gateway routing', () => {
  it('reads Docker lazily and checks each person against their own relay', async () => {
    const f = fixture();
    expect(await f.route([binding()])).toEqual([]);
    f.activate();
    const bindings = [binding(), binding('default-cert', 'default')];
    expect(await f.route(bindings)).toEqual(bindings);
    expect(f.inspectContainer.mock.calls).toEqual([
      [sandboxIdentity(f.project, { userId: 'person', projectDefault: false }).containerName],
      ['original'],
    ]);
    expect(f.isHealthy.mock.calls).toEqual([
      [
        {
          sandbox: { projectId: 'project', userId: 'person', projectDefault: false },
          containerGeneration: 'generation',
        },
      ],
      [
        {
          sandbox: { projectId: 'project', projectDefault: true },
          containerGeneration: 'generation',
        },
      ],
    ]);
    expect(f.projectDefault).toHaveBeenCalledTimes(2);
    f.isHealthy.mockResolvedValue(false);
    expect(await f.route([binding()])).toEqual([]);
  });

  it.each(['getProject', 'projectDefault'] as const)(
    'keeps only an exact cached binding during a failed %s lookup and reports it for retry',
    async (lookup) => {
      const f = fixture();
      f.activate();
      const failure = new Error('store unavailable');
      const onIncomplete = vi.fn();
      const verified = binding('verified');
      const unverified = binding('unknown');
      f[lookup].mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);
      expect(await f.route([binding(), unverified, verified], onIncomplete)).toEqual([
        binding(),
        verified,
      ]);
      expect(onIncomplete.mock.calls).toEqual([
        [failure, binding()],
        [failure, unverified],
      ]);
    },
  );

  it('rejects a project lookup failure when the caller cannot retry a partial snapshot', async () => {
    const f = fixture();
    f.activate();
    const failure = new Error('store unavailable');
    f.getProject.mockRejectedValueOnce(failure);
    await expect(f.route([binding()])).rejects.toMatchObject({ cause: failure });
  });

  it('requires a gateway URL and explicitly enabled control-plane runner', async () => {
    const f = fixture();
    f.activate();
    const runner = { projectId: CONTROL_PLANE_RUNNER_PROJECT_ID, fingerprint256: 'runner' };
    f.getProject.mockResolvedValue(undefined);
    expect(await f.route([runner])).toEqual([]);
    f.context.config.controlPlaneRunner = true;
    expect(await f.route([runner])).toEqual([runner]);
    expect(
      await createEmbeddedAgentGatewayRouting({ ...f.context, agentGatewayUrl: undefined })([
        runner,
      ]),
    ).toEqual([]);
  });

  it.each([
    new DockerError({ kind: 'network', cause: new Error('offline') }),
    new DockerError({ kind: 'other', status: 503, message: 'unavailable' }),
  ])('retains only an exact cached binding on transient failure: %s', async (error) => {
    const f = fixture();
    f.activate();
    f.inspectContainer.mockRejectedValue(error);
    const onIncomplete = vi.fn();
    const bindings = [
      binding(),
      binding('rotated'),
      binding('known', 'other'),
      { ...binding(), projectId: 'other' },
    ];
    expect(await f.route(bindings, onIncomplete)).toEqual([binding()]);
    expect(onIncomplete.mock.calls).toEqual(bindings.map((peer) => [error, peer]));
  });

  it.each([new Error('unknown'), new DockerError({ kind: 'container_not_found', id: 'gone' })])(
    'withdraws cached bindings when health cannot be verified: %s',
    async (error) => {
      const f = fixture();
      f.activate();
      f.inspectContainer.mockRejectedValue(error);
      const onIncomplete = vi.fn();
      expect(await f.route([binding()], onIncomplete)).toEqual([]);
      if (error instanceof DockerError) expect(onIncomplete).not.toHaveBeenCalled();
      else expect(onIncomplete).toHaveBeenCalledExactlyOnceWith(error, binding());
    },
  );
});

describe('embedded gateway readiness', () => {
  const sandbox = { projectId: 'project', userId: 'person', projectDefault: false };

  it('rechecks a healthy sandbox after restoring its missing route before turn repair', async () => {
    const f = fixture();
    f.state.bindings = [];
    f.refreshRoutes.mockImplementation(async () => {
      f.state.bindings = [binding()];
    });
    expect(await f.readiness.agentGatewayReady(sandbox, inspected)).toBe(false);
    expect(f.refreshRoutes).not.toHaveBeenCalled();
    f.isHealthy.mockClear();

    expect(await f.readiness.agentGatewayReady(sandbox, inspected, true)).toBe(true);
    expect(f.refreshRoutes).toHaveBeenCalledOnce();
    expect(f.isHealthy).toHaveBeenCalledTimes(2);
  });

  it('refreshes a healthy relay when the previous binding scan rejected', async () => {
    const f = fixture();
    const failure = new Error('identity store unavailable');
    f.state.bindingProjection = Promise.reject(failure);
    await expect(f.readiness.agentGatewayReady(sandbox, inspected)).rejects.toMatchObject({
      cause: failure,
    });
    f.refreshRoutes.mockImplementation(async () => {
      f.state.bindingProjection = Promise.resolve();
      f.state.bindings = [binding()];
    });
    expect(await f.readiness.agentGatewayReady(sandbox, inspected, true)).toBe(true);
    expect(f.refreshRoutes).toHaveBeenCalledOnce();
  });

  it('shares an in-flight route refresh across waiting turns', async () => {
    const f = fixture();
    f.state.bindings = [];
    let complete!: () => void;
    f.refreshRoutes.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
    );
    const one = f.readiness.agentGatewayReady(sandbox, inspected, true);
    const two = f.readiness.agentGatewayReady(sandbox, inspected, true);
    await vi.waitFor(() => expect(f.isHealthy).toHaveBeenCalledTimes(2));
    expect(f.refreshRoutes).toHaveBeenCalledOnce();
    f.state.bindings = [binding()];
    complete();
    await expect(Promise.all([one, two])).resolves.toEqual([true, true]);
  });

  it('retries once and never readies an unbound peer or a relay that stopped during projection', async () => {
    const f = fixture();
    f.state.bindings = [];
    expect(await f.readiness.agentGatewayReady(sandbox, inspected, true)).toBe(false);
    expect(f.refreshRoutes).toHaveBeenCalledOnce();

    f.refreshRoutes.mockImplementation(async () => {
      f.state.bindings = [binding()];
      f.isHealthy.mockResolvedValue(false);
    });
    expect(await f.readiness.agentGatewayReady(sandbox, inspected, true)).toBe(false);
    expect(f.refreshRoutes).toHaveBeenCalledTimes(2);
  });

  it('treats a route still missing after an incomplete refresh as indeterminate', async () => {
    const f = fixture();
    f.state.bindings = [];
    const failure = new DockerError({ kind: 'network', cause: new Error('daemon unavailable') });
    f.refreshRoutes.mockImplementation(async (onIncomplete) => {
      onIncomplete(failure, binding());
    });
    await expect(f.readiness.agentGatewayReady(sandbox, inspected, true)).rejects.toMatchObject({
      cause: failure,
    });

    f.refreshRoutes.mockImplementation(async (onIncomplete) => {
      onIncomplete(failure, binding());
      f.state.bindings = [binding()];
    });
    expect(await f.readiness.agentGatewayReady(sandbox, inspected, true)).toBe(true);

    f.state.bindings = [];
    f.refreshRoutes.mockImplementation(async (onIncomplete) => {
      onIncomplete(failure, binding('other-fingerprint'));
      onIncomplete(failure, binding('known', 'other-person'));
    });
    expect(await f.readiness.agentGatewayReady(sandbox, inspected, true)).toBe(false);
  });

  it('does not refresh routes without both a healthy relay and a sandbox fingerprint', async () => {
    const f = fixture();
    f.state.bindings = [];
    f.isHealthy.mockResolvedValueOnce(false);
    expect(await f.readiness.agentGatewayReady(sandbox, inspected, true)).toBe(false);
    const withoutFingerprint = {
      ...inspected,
      labels: { [CONTAINER_GENERATION_LABEL]: 'generation' },
    };
    expect(await f.readiness.agentGatewayReady(sandbox, withoutFingerprint, true)).toBe(false);
    expect(f.refreshRoutes).not.toHaveBeenCalled();
  });

  it('waits for projection and requires the matching person, certificate and healthy generation', async () => {
    const f = fixture();
    let release!: () => void;
    f.state.bindingProjection = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = f.readiness.agentGatewayReady(sandbox, inspected);
    await Promise.resolve();
    expect(f.isHealthy).not.toHaveBeenCalled();
    release();
    expect(await ready).toBe(true);
    f.state.bindings = [binding('known', 'other')];
    expect(await f.readiness.agentGatewayReady(sandbox, inspected)).toBe(false);
    f.state.bindings = [binding('rotated')];
    expect(await f.readiness.agentGatewayReady(sandbox, inspected)).toBe(false);
    f.state.bindings = [binding()];
    expect(await f.readiness.agentGatewayReady(sandbox, { ...inspected, labels: {} })).toBe(false);
    expect(await f.readiness.agentGatewayReady(sandbox, { ...inspected, running: false })).toBe(
      false,
    );
    f.readiness.projectRelayControlRef.current = undefined;
    expect(await f.readiness.agentGatewayReady(sandbox, inspected)).toBe(false);
  });
});

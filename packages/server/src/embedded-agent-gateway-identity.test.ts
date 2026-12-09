import { describe, expect, it, vi } from 'vitest';
import { DockerError } from './docker.js';
import type { AgentGatewayConfiguration } from '@verity/vault';
import {
  createEmbeddedAgentGatewayBindingCallbacks,
  createEmbeddedAgentGatewayIdentityProjection,
  createRelayRestartRouteProjection,
} from './embedded-agent-gateway-identity.js';

type Context = Parameters<typeof createEmbeddedAgentGatewayBindingCallbacks>[0];
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const binding = (fingerprint256: string) => ({ projectId: 'project', fingerprint256 });
const tls = { ca: 'ca', cert: 'cert', key: 'key' };
const placeholderCa = { cert: 'ca', key: 'ca-key' };
function fixture() {
  const state: Context['state'] = {
    tls,
    placeholderCa: undefined,
    bindings: [],
    bindingGeneration: 0,
    routingGeneration: 0,
    routingSnapshotGeneration: 0,
    bindingProjection: Promise.resolve(),
    accessToken: 'token',
    codexAuthJson: undefined,
    openCode: undefined,
    people: [],
    personalClaudeTokens: new Map(),
  };
  const updateAndWait = vi
    .fn<(configuration: AgentGatewayConfiguration) => Promise<void>>()
    .mockResolvedValue(undefined);
  const routedAgentGatewayBindings = vi
    .fn<Context['routedAgentGatewayBindings']>()
    .mockImplementation(async (bindings) => bindings);
  const context: Context = {
    state,
    agentGatewayConfiguration: () => ({
      revision: 'test',
      claude: { tls, peerBindings: state.bindings },
    }),
    agentGatewaySynchronizer: {
      update: vi.fn(),
      updateAndWait,
      close: vi.fn(async () => undefined),
    },
    syncAgentGateway: vi.fn(),
    routedAgentGatewayBindings,
  };
  const gatewayMaterial = vi.fn(async () => ({
    tls,
    placeholderCa,
    peerBindings: [binding('current')],
  }));
  const refreshAgentGatewayCredential = vi.fn(async () => undefined);
  const project = () =>
    createEmbeddedAgentGatewayIdentityProjection({
      ...context,
      claudeEgressIdentity: { gatewayMaterial },
      refreshAgentGatewayCredential,
      onRouteRefreshError: vi.fn(),
    }).projectAgentGatewayIdentity;
  return {
    context,
    state,
    updateAndWait,
    routedAgentGatewayBindings,
    gatewayMaterial,
    refreshAgentGatewayCredential,
    project,
  };
}

describe('gateway route projection after relay restart', () => {
  it('coalesces overlapping restart notifications into one follow-up scan', async () => {
    const first = deferred<void>();
    const projectRoutes = vi
      .fn<() => Promise<void>>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(undefined);
    const projection = createRelayRestartRouteProjection(projectRoutes, vi.fn());

    try {
      const queued = Array.from({ length: 10 }, () => projection.refresh());
      expect(projectRoutes).toHaveBeenCalledOnce();
      first.resolve();
      await Promise.all(queued);
      expect(projectRoutes).toHaveBeenCalledTimes(2);
    } finally {
      projection.close();
    }
  });
  it('retries a failed snapshot without another restart or turn and cancels retries on close', async () => {
    vi.useFakeTimers();
    const failure = new Error('identity store unavailable');
    const projectRoutes = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const onError = vi.fn();
    const projection = createRelayRestartRouteProjection(projectRoutes, onError);
    try {
      projectRoutes.mockRejectedValueOnce(failure);
      await projection.refresh();
      expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
      expect(projectRoutes).toHaveBeenCalledOnce();

      await vi.advanceTimersToNextTimerAsync();
      expect(projectRoutes).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);

      projectRoutes.mockRejectedValueOnce(failure);
      await projection.refresh();
      projection.close();
      await vi.runAllTimersAsync();
      expect(projectRoutes).toHaveBeenCalledTimes(3);
    } finally {
      projection.close();
      vi.useRealTimers();
    }
  });
});

describe('embedded Agent Gateway identity projection', () => {
  // Without these the gateway never learns the CA, or keeps signing with a replaced
  // one, and placeholders fail closed without any visible cause.
  it('carries the placeholder CA from snapshots and leaf rotations into the state', async () => {
    const instance = fixture();
    await instance.project()();
    expect(instance.state.placeholderCa).toEqual(placeholderCa);
    const rotated = { ca: 'new-ca', cert: 'new-cert', key: 'new-key' };
    const rotatedCa = { cert: 'new-ca', key: 'new-ca-key' };
    const callbacks = createEmbeddedAgentGatewayBindingCallbacks(instance.context);
    await callbacks.onGatewayLeafChanged!(rotated, rotatedCa);
    expect(instance.state.tls).toEqual(rotated);
    expect(instance.state.placeholderCa).toEqual(rotatedCa);
  });

  it('withdraws revoked bindings synchronously and confirms denial before authorizing new bindings', async () => {
    const instance = fixture();
    instance.state.bindings = [binding('retained'), binding('revoked')];
    const acknowledgement = deferred<void>();
    instance.updateAndWait.mockReturnValueOnce(acknowledgement.promise);
    const callbacks = createEmbeddedAgentGatewayBindingCallbacks(instance.context);
    const changed = callbacks.onBindingsChanged!([binding('retained'), binding('new')]);
    expect(instance.state.bindings).toEqual([binding('retained')]);
    expect(instance.updateAndWait).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        claude: expect.objectContaining({ peerBindings: [binding('retained')] }),
      }),
    );
    expect(instance.routedAgentGatewayBindings).not.toHaveBeenCalled();
    acknowledgement.resolve();
    await changed;
    expect(instance.state.bindings).toEqual([binding('retained'), binding('new')]);
    expect(instance.context.syncAgentGateway).toHaveBeenCalledOnce();
  });

  it('prevents a delayed binding inspection from restoring a subsequently revoked certificate', async () => {
    const instance = fixture();
    const first = deferred<readonly ReturnType<typeof binding>[]>();
    instance.routedAgentGatewayBindings.mockReturnValueOnce(first.promise);
    const callbacks = createEmbeddedAgentGatewayBindingCallbacks(instance.context);
    const oldProjection = callbacks.onBindingsChanged!([binding('old')]);
    await vi.waitFor(() => expect(instance.routedAgentGatewayBindings).toHaveBeenCalledOnce());
    await callbacks.onBindingsChanged!([binding('new')]);
    first.resolve([binding('old')]);
    await oldProjection;
    expect(instance.state.bindings).toEqual([binding('new')]);
    expect(instance.context.syncAgentGateway).toHaveBeenCalledOnce();
  });

  it('restores a retained peer after restart and discards a late inspection from its outage', async () => {
    const instance = fixture();
    const peer = binding('current');
    const revoked = binding('revoked');
    instance.state.bindings = [peer, revoked];
    const callbacks = createEmbeddedAgentGatewayBindingCallbacks(instance.context);
    instance.routedAgentGatewayBindings.mockResolvedValueOnce([]);
    await callbacks.onBindingsChanged!([peer]);
    expect(instance.state.bindings).toEqual([]);

    const first = deferred<readonly ReturnType<typeof binding>[]>();
    instance.routedAgentGatewayBindings.mockReturnValueOnce(first.promise);
    const delayed = callbacks.onBindingsChanged!([peer]);
    await vi.waitFor(() => expect(instance.routedAgentGatewayBindings).toHaveBeenCalledTimes(2));
    await instance.project()(true);
    expect(instance.state.bindings).toEqual([peer]);
    first.resolve([]);
    await delayed;
    expect(instance.state.bindings).toEqual([peer]);
  });

  it('supersedes a binding callback that started during a restart projection', async () => {
    const instance = fixture();
    const peer = binding('current');
    const fresh = deferred<readonly ReturnType<typeof binding>[]>();
    const stale = deferred<readonly ReturnType<typeof binding>[]>();
    const denial = deferred<void>();
    instance.updateAndWait.mockReturnValueOnce(denial.promise);
    instance.routedAgentGatewayBindings
      .mockReturnValueOnce(fresh.promise)
      .mockReturnValueOnce(stale.promise);
    const callbacks = createEmbeddedAgentGatewayBindingCallbacks(instance.context);
    const changing = callbacks.onBindingsChanged!([peer]);
    const projecting = instance.project()();
    await vi.waitFor(() => expect(instance.routedAgentGatewayBindings).toHaveBeenCalledOnce());
    denial.resolve();
    await vi.waitFor(() => expect(instance.routedAgentGatewayBindings).toHaveBeenCalledTimes(2));

    fresh.resolve([peer]);
    await vi.waitFor(() => expect(instance.state.bindings).toEqual([peer]));
    stale.resolve([]);
    await Promise.all([projecting, changing]);
    expect(instance.state.bindings).toEqual([peer]);
  });

  it('keeps a committed revocation in effect when an earlier callback finishes late', async () => {
    const instance = fixture();
    const revoked = binding('revoked');
    const pending = deferred<readonly ReturnType<typeof binding>[]>();
    instance.routedAgentGatewayBindings.mockReturnValueOnce(pending.promise);
    const callbacks = createEmbeddedAgentGatewayBindingCallbacks(instance.context);
    const changing = callbacks.onBindingsChanged!([revoked]);
    await vi.waitFor(() => expect(instance.routedAgentGatewayBindings).toHaveBeenCalledOnce());

    instance.gatewayMaterial.mockResolvedValue({ tls, placeholderCa, peerBindings: [] });
    await instance.project()();
    pending.resolve([revoked]);
    await changing;
    expect(instance.state.bindings).toEqual([]);
  });

  it('ignores a late binding scan failure after a replacement snapshot is published', async () => {
    const instance = fixture();
    let fail!: (error: Error) => void;
    instance.routedAgentGatewayBindings.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    const callbacks = createEmbeddedAgentGatewayBindingCallbacks(instance.context);
    const changing = callbacks.onBindingsChanged!([binding('current')]);
    await vi.waitFor(() => expect(instance.routedAgentGatewayBindings).toHaveBeenCalledOnce());
    const waitingOnOldScan = instance.state.bindingProjection;
    await instance.project()();

    fail(new Error('old scan failed'));
    await expect(changing).resolves.toBeUndefined();
    await expect(waitingOnOldScan).resolves.toBeUndefined();
    expect(instance.state.bindings).toEqual([binding('current')]);
  });

  it('replaces a failed binding scan for verified peers even if another peer needs a retry', async () => {
    const instance = fixture();
    const failure = new Error('identity store unavailable');
    instance.routedAgentGatewayBindings.mockRejectedValueOnce(failure);
    const callbacks = createEmbeddedAgentGatewayBindingCallbacks(instance.context);
    await expect(callbacks.onBindingsChanged!([binding('current')])).rejects.toBe(failure);
    await expect(instance.state.bindingProjection).rejects.toBe(failure);

    const retry = vi.fn();
    instance.routedAgentGatewayBindings.mockImplementationOnce(async (bindings, onIncomplete) => {
      onIncomplete?.(failure, binding('other'));
      return bindings;
    });
    await instance.project()(false, retry);
    expect(retry).toHaveBeenCalledExactlyOnceWith(failure, binding('other'));
    expect(instance.state.bindings).toEqual([binding('current')]);
    await expect(instance.state.bindingProjection).resolves.toBeUndefined();
  });

  it('does not authorize a peer revoked during restart projection', async () => {
    const instance = fixture();
    const peer = binding('current');
    const first = deferred<readonly ReturnType<typeof binding>[]>();
    instance.routedAgentGatewayBindings.mockReturnValueOnce(first.promise);
    const projecting = instance.project()(true);
    await vi.waitFor(() => expect(instance.routedAgentGatewayBindings).toHaveBeenCalledOnce());
    instance.gatewayMaterial.mockResolvedValue({ tls, placeholderCa, peerBindings: [] });
    const callbacks = createEmbeddedAgentGatewayBindingCallbacks(instance.context);
    await callbacks.onBindingsChanged!([]);
    first.resolve([peer]);
    await projecting;
    expect(instance.state.bindings).toEqual([]);
    expect(
      instance.updateAndWait.mock.calls.every(
        ([configuration]) => configuration.claude?.peerBindings?.length === 0,
      ),
    ).toBe(true);
  });

  it('publishes the partial snapshot and retries when a withdrawn peer could not be inspected', async () => {
    vi.useFakeTimers();
    const instance = fixture();
    const peer = binding('current');
    const retained = binding('retained');
    const failure = new DockerError({ kind: 'network', cause: new Error('daemon unavailable') });
    instance.gatewayMaterial.mockResolvedValue({
      tls,
      placeholderCa,
      peerBindings: [peer, retained],
    });
    instance.routedAgentGatewayBindings.mockImplementationOnce(async (_bindings, onIncomplete) => {
      onIncomplete?.(failure, peer);
      return [retained];
    });
    const project = instance.project();
    const onError = vi.fn();
    const projection = createRelayRestartRouteProjection(
      (onIncomplete) => project(false, onIncomplete),
      onError,
    );
    try {
      await projection.refresh();
      expect(instance.state.bindings).toEqual([retained]);
      expect(onError).toHaveBeenCalledExactlyOnceWith(failure);

      await vi.advanceTimersToNextTimerAsync();
      expect(instance.state.bindings).toEqual([peer, retained]);
      expect(instance.updateAndWait).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      projection.close();
      vi.useRealTimers();
    }
  });

  it('retries stale identity material before confirming a boot or unlock projection', async () => {
    const instance = fixture();
    const first = deferred<Awaited<ReturnType<typeof instance.gatewayMaterial>>>();
    instance.gatewayMaterial.mockReturnValueOnce(first.promise);
    const projection = instance.project()(true);
    instance.state.bindingGeneration += 1;
    first.resolve({ tls, placeholderCa, peerBindings: [binding('stale')] });
    await projection;
    expect(instance.gatewayMaterial).toHaveBeenCalledTimes(2);
    expect(instance.state.bindings).toEqual([binding('current')]);
    expect(instance.updateAndWait).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        claude: expect.objectContaining({ peerBindings: [binding('current')] }),
      }),
    );
    expect(instance.context.syncAgentGateway).not.toHaveBeenCalled();
  });

  it('resolves pending credentials on demand and preserves sealed recovery spill', async () => {
    const instance = fixture();
    instance.state.accessToken = undefined;
    const project = instance.project();
    await project();
    expect(instance.refreshAgentGatewayCredential).toHaveBeenCalledOnce();
    expect(instance.context.syncAgentGateway).not.toHaveBeenCalled();
    instance.state.codexAuthJson = null;
    await project();
    expect(instance.context.syncAgentGateway).toHaveBeenCalledOnce();
    expect(instance.state.accessToken).toBeUndefined();
    const dormant = createEmbeddedAgentGatewayIdentityProjection({
      ...instance.context,
      claudeEgressIdentity: undefined,
      refreshAgentGatewayCredential: instance.refreshAgentGatewayCredential,
      onRouteRefreshError: vi.fn(),
    });
    await dormant.projectAgentGatewayIdentity();
    expect(instance.refreshAgentGatewayCredential).toHaveBeenCalledTimes(2);
  });
});

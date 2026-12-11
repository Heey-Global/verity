import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeOAuthResolutionError } from './claudeUsage.js';
import { createEmbeddedAgentGateway } from './embedded-agent-gateway.js';

const synchronizer = vi.hoisted(() => ({
  update: vi.fn(),
  updateAndWait: vi.fn(async (): Promise<void> => undefined),
  close: vi.fn(async (): Promise<void> => undefined),
}));
vi.mock('./agent-gateway-sync.js', () => ({
  startAgentGatewaySynchronizer: vi.fn(() => synchronizer),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function gateway() {
  const credentials = {
    getAccessToken: vi.fn(async (): Promise<string | undefined> => 'fresh-token'),
    persistCodexCredentialUpdate: vi.fn(async () => true),
  };
  const getClaudeCredentialSync = vi.fn(() => credentials);
  const onError = vi.fn();
  const result = createEmbeddedAgentGateway({
    config: {
      agentGatewayControlSocket: '/unused/control.sock',
      agentGatewayUnsealKey: 'test-key',
    },
    personalProviderCredentials: { persistCodexUpdate: vi.fn(async () => true) },
    getClaudeCredentialSync,
    onError,
  });
  return { ...result, credentials, getClaudeCredentialSync, onError };
}

beforeEach(() => vi.clearAllMocks());

describe('embedded Agent Gateway foundation', () => {
  it('defers credential and logger access until their owning bootstrap stages exist', () => {
    const instance = gateway();
    expect(instance.getClaudeCredentialSync).not.toHaveBeenCalled();
    expect(instance.onError).not.toHaveBeenCalled();
    expect(instance.agentGatewayConfiguration()).toBeUndefined();
    instance.syncAgentGateway();
    expect(synchronizer.update).not.toHaveBeenCalled();
  });

  it('keeps unresolved credentials distinct from explicit revocation and a fresh login', () => {
    const instance = gateway();
    instance.state.tls = { ca: 'ca', cert: 'cert', key: 'key' };
    const pending = instance.agentGatewayConfiguration()!;
    expect(pending.claude.credential).toEqual({ unsealKey: 'test-key' });
    expect(pending.codex).toBeUndefined();
    instance.state.accessToken = null;
    instance.state.codexAuthJson = null;
    const revoked = instance.agentGatewayConfiguration()!;
    expect(revoked.claude.credential?.accessToken).toBeNull();
    expect(revoked.codex?.credential.authJson).toBeNull();
    instance.state.accessToken = 'fresh-token';
    instance.state.codexAuthJson = '{"tokens":{}}';
    const fresh = instance.agentGatewayConfiguration()!;
    expect(fresh.claude.credential?.accessToken).toBe('fresh-token');
    expect(fresh.codex?.credential.authJson).toBe('{"tokens":{}}');
    expect(new Set([pending.revision, revoked.revision, fresh.revision]).size).toBe(3);
  });

  // The placeholder gateway signs host certificates sandboxes must accept; a CA other
  // than the one the gateway's own leaf chains to is one no sandbox trusts, and its
  // key must not reach the gateway at all.
  it('sends the placeholder CA only for the CA the gateway leaf chains to', () => {
    const instance = gateway();
    instance.state.tls = { ca: 'ca', cert: 'cert', key: 'key' };
    const without = instance.agentGatewayConfiguration()!;
    expect(without.placeholder).toBeUndefined();
    instance.state.placeholderCa = { cert: 'ca', key: 'ca-key' };
    const withCa = instance.agentGatewayConfiguration()!;
    expect(withCa.placeholder).toEqual({ ca: { cert: 'ca', key: 'ca-key' } });
    expect(withCa.revision).not.toBe(without.revision);
    instance.state.placeholderCa = { cert: 'other-ca', key: 'other-key' };
    expect(instance.agentGatewayConfiguration()!.placeholder).toBeUndefined();
  });

  it('normalizes binding order in revisions while retaining changes to personal logins', () => {
    const instance = gateway();
    instance.state.tls = { ca: 'ca', cert: 'cert', key: 'key' };
    instance.state.bindings = [
      { projectId: 'one', fingerprint256: 'first' },
      { projectId: 'two', userId: 'person', fingerprint256: 'second' },
    ];
    const original = instance.agentGatewayConfiguration()!;
    instance.state.bindings = [...instance.state.bindings].reverse();
    expect(instance.agentGatewayConfiguration()!.revision).toBe(original.revision);
    instance.state.people = [{ userId: 'person', claude: { accessToken: 'personal-token' } }];
    const changed = instance.agentGatewayConfiguration()!;
    expect(changed.revision).not.toBe(original.revision);
    expect(changed.personal?.people).toEqual(instance.state.people);
  });

  it('retries a turn snapshot if a binding changes during credential resolution', async () => {
    const instance = gateway();
    instance.state.tls = { ca: 'ca', cert: 'cert', key: 'key' };
    const first = deferred<string | undefined>();
    instance.credentials.getAccessToken.mockReturnValueOnce(first.promise);
    const turn = instance.synchronizeAgentGatewayForTurn();
    await vi.waitFor(() => expect(instance.credentials.getAccessToken).toHaveBeenCalledOnce());
    instance.state.bindingGeneration += 1;
    instance.state.bindings = [{ projectId: 'new', fingerprint256: 'current' }];
    first.resolve('stale-token');
    await turn;
    expect(instance.credentials.getAccessToken).toHaveBeenCalledTimes(2);
    expect(synchronizer.updateAndWait).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        claude: expect.objectContaining({
          peerBindings: instance.state.bindings,
          credential: { unsealKey: 'test-key', accessToken: 'fresh-token' },
        }),
      }),
    );
  });

  it('waits for the binding projection and gateway acknowledgement before starting a turn', async () => {
    const instance = gateway();
    instance.state.tls = { ca: 'ca', cert: 'cert', key: 'key' };
    const projection = deferred<void>();
    const acknowledgement = deferred<void>();
    instance.state.bindingProjection = projection.promise;
    synchronizer.updateAndWait.mockReturnValueOnce(acknowledgement.promise);
    let finished = false;
    const turn = instance.synchronizeAgentGatewayForTurn().then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(instance.credentials.getAccessToken).not.toHaveBeenCalled();
    projection.resolve();
    await vi.waitFor(() => expect(synchronizer.updateAndWait).toHaveBeenCalledOnce());
    expect(finished).toBe(false);
    acknowledgement.resolve();
    await turn;
    expect(finished).toBe(true);
  });
  // Observed: with the server's Claude login unreadable, every turn failed with
  // "Claude login needs renewal", Codex and personal-account turns included,
  // and signing in to a personal account did not help.
  it('starts a turn without the Claude credential when the server login needs renewal', async () => {
    const instance = gateway();
    instance.state.tls = { ca: 'ca', cert: 'cert', key: 'key' };
    instance.state.accessToken = 'expired-token';
    instance.credentials.getAccessToken.mockRejectedValueOnce(
      new ClaudeOAuthResolutionError('relogin_required', 'invalid_credentials'),
    );
    await instance.synchronizeAgentGatewayForTurn();
    expect(instance.state.accessToken).toBeNull();
    expect(synchronizer.updateAndWait).toHaveBeenCalledOnce();
  });

  it('keeps the last Claude credential through a transient refresh failure', async () => {
    const instance = gateway();
    instance.state.tls = { ca: 'ca', cert: 'cert', key: 'key' };
    instance.state.accessToken = 'last-token';
    instance.credentials.getAccessToken.mockRejectedValueOnce(
      new ClaudeOAuthResolutionError('refresh_failed', 'refresh_transport_error'),
    );
    await instance.synchronizeAgentGatewayForTurn();
    expect(instance.state.accessToken).toBe('last-token');
    expect(synchronizer.updateAndWait).toHaveBeenCalledOnce();
  });

  // Anything else (a sealed store, a broken provider) still stops the turn.
  it('still fails a turn on errors other than a Claude sign-in state', async () => {
    const instance = gateway();
    instance.state.tls = { ca: 'ca', cert: 'cert', key: 'key' };
    instance.credentials.getAccessToken.mockRejectedValueOnce(new Error('store sealed'));
    await expect(instance.synchronizeAgentGatewayForTurn()).rejects.toThrow('store sealed');
    expect(synchronizer.updateAndWait).not.toHaveBeenCalled();
  });
});

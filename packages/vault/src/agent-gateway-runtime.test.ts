import { openCodeTurnGrantSocketPath, openCodeTurnBadgeDigest } from './opencode-turn-grants.js';
import type { IncomingMessage } from 'node:http';
import { createServer, Socket } from 'node:net';
import { TLSSocket } from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { configureAgentGateway, readCodexAccessToken } from './agent-gateway-control.js';
import {
  CONTROL_PLANE_GATEWAY_PROJECT_ID,
  logCodexEgressRequestEnd,
  logClaudeEgressRequestEnd,
  startAgentGatewayRuntime,
  type AgentGatewayRuntime,
} from './agent-gateway-runtime.js';
import { AgentGatewaySpill } from './agent-gateway-spill.js';
import {
  assertSecretSafeOperation,
  issueSecretPlaceholder,
  secretHttpSocketPath,
} from './secret-http-service.js';
import type { PlaceholderGatewayOptions } from './secret-placeholder-gateway.js';
import { SecretPlaceholderRefusedError } from './secret-placeholder-socket.js';
import type { ClaudeEgressMtlsGatewayOptions } from './claude-egress-mtls.js';
import type { CodexEgressGatewayOptions } from './codex-egress-gateway.js';

/** A peer outside any TLS binding: without a personal section it keeps the instance login. */
const plainSocket = new Socket();

const roots: string[] = [];
const runtimes: AgentGatewayRuntime[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('standalone agent gateway runtime', () => {
  // The path a Server takes once it sends the CA: the gateway listens, the Safe socket
  // offers placeholders, and both end with the section or the runtime.
  it('starts the placeholder gateway with a usable CA and offers placeholders on the Safe socket', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=Egress CA',
        '-addext',
        'basicConstraints=critical,CA:TRUE',
        '-addext',
        'keyUsage=critical,keyCertSign',
        '-keyout',
        'ca.key',
        '-out',
        'ca.crt',
      ],
      { cwd: root, stdio: 'ignore' },
    );
    const ca = {
      cert: await readFile(join(root, 'ca.crt'), 'utf8'),
      key: await readFile(join(root, 'ca.key'), 'utf8'),
    };
    const gateway = {
      port: 9445,
      acceptTunnel: vi.fn(),
      reloadTls: vi.fn(),
      close: vi.fn(async () => undefined),
    };
    const startPlaceholderGateway = vi.fn<
      (options: PlaceholderGatewayOptions) => Promise<typeof gateway>
    >(async () => gateway);
    let claudeOptions: ClaudeEgressMtlsGatewayOptions | undefined;
    const runtime = await startAgentGatewayRuntime({
      ...runtimeOptions(root, async (options) => {
        claudeOptions = options;
        return { port: 9443, close: vi.fn(async () => undefined), reloadTls: vi.fn() };
      }),
      placeholderPort: 9445,
      startPlaceholderGateway,
      secretHttp: { resolveSecret: async () => Buffer.from('sk_live_value') },
    });
    runtimes.push(runtime);
    const configuration = {
      revision: 'with-placeholder',
      claude: {
        tls: { ca: 'ca', cert: 'cert', key: 'key' },
        peerBindings: [{ projectId: 'one', fingerprint256: '1'.repeat(64) }],
        credential: { unsealKey: '6a'.repeat(32), accessToken: 'token' },
      },
    };
    const safeSocket = secretHttpSocketPath(join(root, 'control.sock'));
    await configureAgentGateway(join(root, 'control.sock'), {
      ...configuration,
      placeholder: { ca },
    });
    expect(runtime.status()).toMatchObject({ placeholderReady: true, placeholderPort: 9445 });
    // The sandbox's connector reaches the placeholder gateway through the model-account
    // listener: its CONNECTs are handed over as they are.
    const connect = () => ({ end: vi.fn(), on: vi.fn(), destroy: vi.fn() });
    const handed = connect();
    const request = { url: 'api.example.com:443' } as IncomingMessage;
    claudeOptions!.onConnect!(request, handed as unknown as Socket, Buffer.alloc(0));
    expect(gateway.acceptTunnel).toHaveBeenCalledExactlyOnceWith(request, handed, Buffer.alloc(0));
    // The same CA in another PEM layout is no new CA: nothing restarts.
    await configureAgentGateway(join(root, 'control.sock'), {
      ...configuration,
      placeholder: { ca: { ...ca, cert: ca.cert.replaceAll('\n', '\r\n') } },
    });
    expect(startPlaceholderGateway).toHaveBeenCalledOnce();
    expect(gateway.close).not.toHaveBeenCalled();
    await expect(assertSecretSafeOperation(safeSocket, 'placeholder')).resolves.toBeUndefined();
    // Issued only to the peer the gateway's bindings give the project.
    const issue = (projectId: string) =>
      issueSecretPlaceholder({
        socketPath: safeSocket,
        request: {
          purpose: 'cli',
          projectId,
          peerFingerprint: '1'.repeat(64),
          destinations: ['api.example.com'],
          ttlSeconds: 60,
        },
        source: { dopplerProject: 'p', dopplerConfig: 'c', secretName: 'S', token: 't' },
      });
    await expect(issue('one')).resolves.toMatchObject({ placeholder: expect.any(String) });
    await expect(issue('two')).rejects.toBeInstanceOf(SecretPlaceholderRefusedError);

    // A new configuration that binds the certificate to no project ends its placeholder.
    const { placeholder } = await issue('one');
    const registry = startPlaceholderGateway.mock.calls[0]![0].registry;
    expect(registry.exchange('1'.repeat(64), 'api.example.com', placeholder)).toBeDefined();
    await configureAgentGateway(join(root, 'control.sock'), {
      ...configuration,
      claude: {
        ...configuration.claude,
        peerBindings: [{ projectId: 'one', fingerprint256: '2'.repeat(64) }],
      },
      placeholder: { ca },
    });
    expect(registry.exchange('1'.repeat(64), 'api.example.com', placeholder)).toBeUndefined();

    await configureAgentGateway(join(root, 'control.sock'), configuration);
    expect(gateway.close).toHaveBeenCalledOnce();
    expect(runtime.status()).toMatchObject({ placeholderReady: false });
    await expect(assertSecretSafeOperation(safeSocket, 'placeholder')).rejects.toThrow();
    // Without a gateway a CONNECT is told so, distinct from a host no placeholder covers.
    const refused = connect();
    claudeOptions!.onConnect!(request, refused as unknown as Socket, Buffer.alloc(0));
    expect(refused.end).toHaveBeenCalledWith(expect.stringMatching(/^HTTP\/1\.1 503 /u));
    expect(gateway.acceptTunnel).toHaveBeenCalledOnce();
  });

  // Model-account egress must keep working when the placeholder gateway cannot start,
  // and status must then not promise placeholders.
  it('configures model egress and reports no placeholders when the placeholder CA is unusable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    const startPlaceholderGateway = vi.fn();
    const runtime = await startAgentGatewayRuntime({
      ...runtimeOptions(root, async () => ({
        port: 9443,
        close: vi.fn(async () => undefined),
        reloadTls: vi.fn(),
      })),
      placeholderPort: 9445,
      startPlaceholderGateway,
    });
    runtimes.push(runtime);
    await configureAgentGateway(join(root, 'control.sock'), {
      revision: 'with-placeholder',
      claude: {
        tls: { ca: 'ca', cert: 'cert', key: 'key' },
        peerBindings: [{ projectId: 'one', fingerprint256: '1'.repeat(64) }],
        credential: { unsealKey: '6a'.repeat(32), accessToken: 'token' },
      },
      placeholder: {
        ca: {
          cert: '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n',
          key: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n',
        },
      },
    });
    expect(runtime.status()).toMatchObject({
      configured: true,
      listenerReady: true,
      placeholderReady: false,
    });
    expect(startPlaceholderGateway).not.toHaveBeenCalled();
  });

  it('reports an OpenCode-only gateway healthy once its shared listener is ready', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    const startCodexGateway = vi.fn(async () => ({
      port: 9444,
      reloadTls: vi.fn(),
      close: vi.fn(async () => undefined),
    }));
    const runtime = await startAgentGatewayRuntime({
      ...runtimeOptions(root, async () => {
        throw new Error('Claude listener must not start');
      }),
      codexPort: 9444,
      codexListenerAuthority: 'verity-agent-gateway:9444',
      startCodexGateway,
    });
    runtimes.push(runtime);

    await configureAgentGateway(join(root, 'control.sock'), {
      revision: 'opencode-only',
      claude: {
        tls: { ca: 'ca', cert: 'cert', key: 'key' },
        peerBindings: [{ projectId: 'one', fingerprint256: '1'.repeat(64) }],
      },
      opencode: { baseUrl: 'https://provider.example/v1', apiKey: 'provider-key' },
    });

    await expect(health(runtime.healthPort)).resolves.toMatchObject({
      configured: true,
      opencodeReady: true,
      codexListenerReady: true,
      codexPort: 9444,
    });
    expect(startCodexGateway).toHaveBeenCalledOnce();
  });

  // A gateway started without its state volume must keep running for Doppler and the
  // provider gateways; only built-in storage stays off, with the cause in the log.
  it('keeps running without built-in storage when its state is not a mounted volume', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const runtime = await startAgentGatewayRuntime({
        ...runtimeOptions(root, async () => {
          throw new Error('Unconfigured Claude listener must not start');
        }),
        safeMasterKeyPath: join(root, 'safe-master.key'),
        requireMountedSafeState: true,
      });
      runtimes.push(runtime);
      // Unconfigured, it answers 503; what matters is that it started and answers.
      await expect(health(runtime.healthPort, 503)).resolves.toBeDefined();
      expect(logged.mock.calls.flat().join('\n')).toContain('state volume not mounted');
      await expect(stat(join(root, 'safe-master.key'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      logged.mockRestore();
    }
  });

  it('serves health independently and reflects control-plane configuration', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    const socketPath = join(root, 'control.sock');
    let gatewayOptions: ClaudeEgressMtlsGatewayOptions | undefined;
    let tokenVisibleDuringStart = false;
    const startClaudeGateway = vi.fn(async (options: ClaudeEgressMtlsGatewayOptions) => {
      gatewayOptions = options;
      tokenVisibleDuringStart = (await options.accessToken('one', plainSocket)) === 'shadow-token';
      return {
        port: 9443,
        reloadTls: vi.fn(),
        close: vi.fn(async () => undefined),
      };
    });
    const runtime = await startAgentGatewayRuntime(runtimeOptions(root, startClaudeGateway));
    runtimes.push(runtime);

    await expect(health(runtime.healthPort, 503)).resolves.toEqual({
      ready: true,
      configured: false,
      claudePeerCount: 0,
      credentialReady: false,
      listenerReady: false,
      perUserCredentials: true,
      perConnectionCredentials: true,
      controlProviderAccounts: true,
      placeholderReady: false,
    });
    await configureAgentGateway(socketPath, {
      revision: 'snapshot-2',
      claude: {
        tls: { ca: 'ca', cert: 'cert', key: 'key' },
        peerBindings: [
          { projectId: 'one', fingerprint256: '1'.repeat(64) },
          { projectId: 'two', fingerprint256: '2'.repeat(64) },
        ],
        credential: { unsealKey: '6a'.repeat(32), accessToken: 'shadow-token' },
      },
    });

    await expect(health(runtime.healthPort)).resolves.toEqual({
      ready: true,
      configured: true,
      revision: 'snapshot-2',
      claudePeerCount: 2,
      credentialReady: true,
      listenerReady: true,
      claudePort: 9443,
      perUserCredentials: true,
      perConnectionCredentials: true,
      controlProviderAccounts: true,
      placeholderReady: false,
    });
    expect(startClaudeGateway).toHaveBeenCalledOnce();
    expect(tokenVisibleDuringStart).toBe(true);
    await expect(gatewayOptions?.accessToken('one', plainSocket)).resolves.toBe('shadow-token');

    await configureAgentGateway(socketPath, {
      ...configuration('6a'.repeat(32)),
      revision: 'revoked',
      claude: {
        ...configuration('6a'.repeat(32)).claude,
        credential: { unsealKey: '6a'.repeat(32), accessToken: null },
      },
    });
    await expect(health(runtime.healthPort, 503)).resolves.toMatchObject({
      credentialReady: false,
      listenerReady: true,
    });
    await expect(gatewayOptions?.accessToken('one', plainSocket)).rejects.toThrow(
      'Claude egress has no OAuth token configured',
    );
  });

  // The instance login was the administrator's. Once the Server sends the
  // personal section, a member's sandbox is served with that member's own login
  // or not at all; a withdrawn login stops serving at once.
  it("serves each person's sandbox with that person's own login and nobody else's", async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    let claude: ClaudeEgressMtlsGatewayOptions | undefined;
    let codex: CodexEgressGatewayOptions | undefined;
    const runtime = await startAgentGatewayRuntime({
      ...runtimeOptions(root, async (options) => {
        claude = options;
        return { port: 9443, reloadTls: vi.fn(), close: vi.fn(async () => undefined) };
      }),
      codexPort: 9444,
      codexListenerAuthority: 'verity-agent-gateway:9444',
      startCodexGateway: async (options) => {
        codex = options;
        return { port: 9444, reloadTls: vi.fn(), close: vi.fn(async () => undefined) };
      },
    });
    runtimes.push(runtime);
    const key = '6a'.repeat(32);
    const peerBindings = [
      { projectId: 'one', userId: 'admin', fingerprint256: '1'.repeat(64) },
      { projectId: 'one', userId: 'lena', fingerprint256: '2'.repeat(64) },
      { projectId: 'one', userId: 'mia', fingerprint256: '3'.repeat(64) },
      {
        projectId: CONTROL_PLANE_GATEWAY_PROJECT_ID,
        userId: 'admin',
        fingerprint256: '5'.repeat(64),
      },
    ];
    const admin = peer('1'.repeat(64));
    const lena = peer('2'.repeat(64));
    const mia = peer('3'.repeat(64));
    const control = peer('5'.repeat(64));
    const namedOpenCode = {
      connectionId: '00000000-0000-0000-0000-000000000001',
      baseUrl: 'https://shared.example/v1',
      apiKey: 'shared-open-code',
    };
    const claudeAccount = '00000000-0000-0000-0000-000000000003';
    const codexAccount = '00000000-0000-0000-0000-000000000004';
    const lenaCodex = JSON.stringify({
      tokens: {
        access_token: 'lena-codex',
        refresh_token: 'lena-refresh',
        account_id: 'acct-lena',
      },
    });
    const base = {
      ...configuration(key, 'admin-token'),
      claude: { ...configuration(key, 'admin-token').claude, peerBindings },
      opencode: { baseUrl: 'https://admin.example/v1', apiKey: 'admin-oc' },
    };
    // A Server without the personal section routes only the administrator's
    // sandboxes; this gateway then keeps serving the instance login as before.
    await configureAgentGateway(join(root, 'control.sock'), base);
    await expect(claude?.accessToken('one', mia)).resolves.toBe('admin-token');

    await configureAgentGateway(join(root, 'control.sock'), {
      ...base,
      revision: 'personal',
      personal: {
        instanceUserId: 'admin',
        unsealKey: key,
        people: [
          {
            userId: 'lena',
            claude: { accessToken: 'lena-token', connectionId: claudeAccount },
            codex: {
              sourceRevision: 'a'.repeat(64),
              authJson: lenaCodex,
              connectionId: codexAccount,
            },
            opencode: { baseUrl: 'https://lena.example/v1', apiKey: 'lena-oc' },
            openCodeAccounts: [namedOpenCode],
          },
          { userId: 'admin', openCodeAccounts: [namedOpenCode] },
        ],
      },
    });
    await expect(claude?.accessToken('one', admin)).resolves.toBe('admin-token');
    await expect(claude?.accessToken('one', lena)).resolves.toBe('lena-token');
    await expect(claude?.accessToken('one', mia)).rejects.toThrow('no login for this person');
    await expect(codex?.credential(lena)).resolves.toEqual({
      accessToken: 'lena-codex',
      accountId: 'acct-lena',
    });
    await expect(codex?.credential(mia)).rejects.toThrow('no login for this person');
    // Background work for a person reads only that person's own token.
    await expect(readCodexAccessToken(join(root, 'control.sock'), 'lena')).resolves.toEqual({
      accessToken: 'lena-codex',
      accountId: 'acct-lena',
    });
    await expect(readCodexAccessToken(join(root, 'control.sock'), 'mia')).resolves.toBeUndefined();
    await expect(codex?.opencodeCredential?.(admin)).resolves.toEqual({
      baseUrl: 'https://admin.example/v1',
      apiKey: 'admin-oc',
    });
    await expect(codex?.opencodeCredential?.(lena)).resolves.toBeUndefined();
    const badge = 'a'.repeat(43);
    let grant = {
      digest: openCodeTurnBadgeDigest(badge),
      projectId: 'one',
      userId: 'admin',
      connectionId: namedOpenCode.connectionId,
    };
    const namedCredential = { baseUrl: namedOpenCode.baseUrl, apiKey: namedOpenCode.apiKey };
    await expect(
      codex?.opencodeCredential?.(admin, namedOpenCode.connectionId, badge),
    ).resolves.toBeUndefined();
    const claudeBadge = 'c'.repeat(43);
    const codexBadge = 'd'.repeat(43);
    const controlInstanceBadge = 'b'.repeat(43);
    const controlGrants = [
      ['opencode', namedOpenCode.connectionId, badge],
      ['claude', claudeAccount, claudeBadge],
      ['codex', codexAccount, codexBadge],
    ].map(([provider, connectionId, badge]) => ({
      projectId: CONTROL_PLANE_GATEWAY_PROJECT_ID,
      provider,
      digest: openCodeTurnBadgeDigest(badge!),
      connectionId,
    }));
    const grantServer = createServer((socket) => {
      socket.setEncoding('utf8');
      let request = '';
      socket.on('data', (chunk: string) => {
        request += chunk;
        if (!request.endsWith('\n')) return;
        const candidate = JSON.parse(request) as Record<string, unknown>;
        if (
          controlGrants.some((grant) =>
            Object.entries(grant).every(([key, value]) => candidate[key] === value),
          )
        ) {
          socket.end(JSON.stringify('lena'));
        } else if (
          candidate.projectId === CONTROL_PLANE_GATEWAY_PROJECT_ID &&
          candidate.provider === 'opencode' &&
          candidate.connectionId === 'instance' &&
          candidate.digest === openCodeTurnBadgeDigest(controlInstanceBadge)
        ) {
          socket.end('null');
        } else {
          socket.end(
            Object.entries(grant).every(([key, value]) => candidate[key] === value) ? '1' : '0',
          );
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      grantServer.once('error', reject);
      grantServer.listen(openCodeTurnGrantSocketPath(join(root, 'control.sock')), resolve);
    });
    try {
      await expect(
        codex?.opencodeCredential?.(admin, namedOpenCode.connectionId, badge),
      ).resolves.toEqual(namedCredential);
      await expect(
        codex?.opencodeCredential?.(admin, namedOpenCode.connectionId),
      ).resolves.toBeUndefined();
      await expect(
        codex?.opencodeCredential?.(lena, namedOpenCode.connectionId, badge),
      ).resolves.toBeUndefined();
      await expect(
        codex?.opencodeCredential?.(mia, namedOpenCode.connectionId, badge),
      ).resolves.toBeUndefined();
      await expect(
        codex?.opencodeCredential?.(control, namedOpenCode.connectionId, badge),
      ).resolves.toEqual(namedCredential);
      await expect(codex?.opencodeCredential?.(control)).resolves.toBeUndefined();
      await expect(
        codex?.opencodeCredential?.(control, 'instance', badge),
      ).resolves.toBeUndefined();
      await expect(
        codex?.opencodeCredential?.(control, 'instance', controlInstanceBadge),
      ).resolves.toEqual(base.opencode);
      await expect(claude?.accessToken(CONTROL_PLANE_GATEWAY_PROJECT_ID, control)).rejects.toThrow(
        'no login',
      );
      await expect(
        claude?.accessToken(CONTROL_PLANE_GATEWAY_PROJECT_ID, control, claudeAccount, claudeBadge),
      ).resolves.toBe('lena-token');
      await expect(codex?.credential(control, codexAccount, claudeBadge)).rejects.toThrow(
        'no login',
      );
      await expect(codex?.credential(control, codexAccount, codexBadge)).resolves.toEqual({
        accessToken: 'lena-codex',
        accountId: 'acct-lena',
      });
      await expect(
        codex?.opencodeCredential?.(admin, '00000000-0000-0000-0000-000000000002', badge),
      ).resolves.toBeUndefined();
      await expect(codex?.opencodeCredential?.(mia)).resolves.toBeUndefined();
      grant = { ...grant, projectId: 'other' };
      await expect(
        codex?.opencodeCredential?.(admin, namedOpenCode.connectionId, badge),
      ).resolves.toBeUndefined();
      grant = { ...grant, projectId: 'one' };
      await expect(
        codex?.opencodeCredential?.(admin, namedOpenCode.connectionId, badge),
      ).resolves.toEqual(namedCredential);
      await configureAgentGateway(join(root, 'control.sock'), {
        ...base,
        revision: 'lena-signed-out',
        personal: { instanceUserId: 'admin', unsealKey: key, people: [] },
      });
      await expect(
        codex?.opencodeCredential?.(admin, namedOpenCode.connectionId, badge),
      ).resolves.toBeUndefined();
    } finally {
      await new Promise<void>((resolve, reject) =>
        grantServer.close((error) => (error ? reject(error) : resolve())),
      );
    }
    await expect(
      codex?.opencodeCredential?.(admin, namedOpenCode.connectionId, badge),
    ).resolves.toBeUndefined();
    // A peer that matches no binding is nobody, not the administrator.
    await expect(claude?.accessToken('one', peer('4'.repeat(64)))).rejects.toThrow(
      'no login for this person',
    );

    await expect(claude?.accessToken('one', lena)).rejects.toThrow('no login for this person');
    await expect(codex?.credential(lena)).rejects.toThrow('no login for this person');
  });

  // A turn named an account; it runs on exactly that account or not at all.
  it("serves a named account only to that account's person, with no fallback", async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    let claude: ClaudeEgressMtlsGatewayOptions | undefined;
    let codex: CodexEgressGatewayOptions | undefined;
    const runtime = await startAgentGatewayRuntime({
      ...runtimeOptions(root, async (options) => {
        claude = options;
        return { port: 9443, reloadTls: vi.fn(), close: vi.fn(async () => undefined) };
      }),
      codexPort: 9444,
      codexListenerAuthority: 'verity-agent-gateway:9444',
      startCodexGateway: async (options) => {
        codex = options;
        return { port: 9444, reloadTls: vi.fn(), close: vi.fn(async () => undefined) };
      },
    });
    runtimes.push(runtime);
    const key = '6b'.repeat(32);
    const peerBindings = [
      { projectId: 'one', userId: 'admin', fingerprint256: '1'.repeat(64) },
      { projectId: 'one', userId: 'lena', fingerprint256: '2'.repeat(64) },
      { projectId: 'one', userId: 'mia', fingerprint256: '3'.repeat(64) },
    ];
    const admin = peer('1'.repeat(64));
    const lena = peer('2'.repeat(64));
    const mia = peer('3'.repeat(64));
    const pro = '11111111-1111-4111-8111-111111111111';
    const max = '22222222-2222-4222-8222-222222222222';
    const work = '33333333-3333-4333-8333-333333333333';
    const miaOwn = '44444444-4444-4444-8444-444444444444';
    const codexLogin = (token: string) =>
      JSON.stringify({
        tokens: { access_token: token, refresh_token: `${token}-r`, account_id: `acct-${token}` },
      });
    const base = {
      ...configuration(key, 'admin-token'),
      claude: { ...configuration(key, 'admin-token').claude, peerBindings },
    };
    await configureAgentGateway(join(root, 'control.sock'), {
      ...base,
      revision: 'accounts',
      personal: {
        instanceUserId: 'admin',
        unsealKey: key,
        people: [
          {
            userId: 'lena',
            claude: { accessToken: 'lena-pro', connectionId: pro },
            accounts: [
              { connectionId: max, claude: { accessToken: 'lena-max' } },
              {
                connectionId: work,
                codex: { sourceRevision: 'b'.repeat(64), authJson: codexLogin('work') },
              },
            ],
          },
          { userId: 'mia', claude: { accessToken: 'mia-own', connectionId: miaOwn } },
        ],
      },
    });
    await expect(claude?.accessToken('one', lena)).resolves.toBe('lena-pro');
    await expect(claude?.accessToken('one', lena, pro)).resolves.toBe('lena-pro');
    await expect(claude?.accessToken('one', lena, max)).resolves.toBe('lena-max');
    // Someone else's account is nothing for Lena, not her default.
    await expect(claude?.accessToken('one', lena, miaOwn)).rejects.toThrow('no login');
    await expect(claude?.accessToken('one', mia, max)).rejects.toThrow('no login');
    // Nor does a named account fall back to the instance login for its owner.
    await expect(claude?.accessToken('one', admin, max)).rejects.toThrow('no login');
    // Codex: only the extra account exists, and only when named.
    await expect(codex?.credential(lena, work)).resolves.toEqual({
      accessToken: 'work',
      accountId: 'acct-work',
    });
    await expect(codex?.credential(lena)).rejects.toThrow('no login for this person');
    await expect(
      readCodexAccessToken(join(root, 'control.sock'), 'lena', work),
    ).resolves.toMatchObject({ accessToken: 'work' });
    await expect(
      readCodexAccessToken(join(root, 'control.sock'), 'mia', work),
    ).resolves.toBeUndefined();
  });

  it('rejects duplicate peer bindings without replacing the active snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    const socketPath = join(root, 'control.sock');
    const runtime = await startAgentGatewayRuntime(
      runtimeOptions(root, async () => ({
        port: 9443,
        reloadTls: vi.fn(),
        close: vi.fn(async () => undefined),
      })),
    );
    runtimes.push(runtime);
    const binding = { projectId: 'one', fingerprint256: '1'.repeat(64) };

    await expect(
      configureAgentGateway(socketPath, {
        revision: 'invalid',
        claude: {
          tls: { ca: 'ca', cert: 'cert', key: 'key' },
          peerBindings: [binding, { ...binding, projectId: 'two' }],
          credential: { unsealKey: '6a'.repeat(32), accessToken: 'shadow-token' },
        },
      }),
    ).rejects.toThrow('control request failed');
    await expect(health(runtime.healthPort, 503)).resolves.toMatchObject({ configured: false });
  });

  it('recovers the encrypted credential after a gateway-only restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    const key = '6a'.repeat(32);
    const first = await startAgentGatewayRuntime(
      runtimeOptions(root, async () => ({
        port: 9443,
        reloadTls: vi.fn(),
        close: vi.fn(async () => undefined),
      })),
    );
    await configureAgentGateway(join(root, 'control.sock'), configuration(key, 'recovered-token'));
    await first.close();

    let gatewayOptions: ClaudeEgressMtlsGatewayOptions | undefined;
    const startClaudeGateway = vi.fn(async (options: ClaudeEgressMtlsGatewayOptions) => {
      gatewayOptions = options;
      return {
        port: 9443,
        reloadTls: vi.fn(),
        close: vi.fn(async () => undefined),
      };
    });
    const second = await startAgentGatewayRuntime(runtimeOptions(root, startClaudeGateway));
    runtimes.push(second);
    await configureAgentGateway(join(root, 'control.sock'), configuration(key));

    await expect(gatewayOptions?.accessToken('one', plainSocket)).resolves.toBe('recovered-token');
    expect(second.status()).toMatchObject({ credentialReady: true, listenerReady: true });

    await configureAgentGateway(join(root, 'control.sock'), {
      revision: 'server-disabled-projection',
      claude: {
        tls: { ca: 'ca', cert: 'cert', key: 'key' },
        peerBindings: [{ projectId: 'one', fingerprint256: '1'.repeat(64) }],
      },
    });
    expect(second.status()).toMatchObject({ credentialReady: false, listenerReady: true });
    await expect(
      new AgentGatewaySpill(join(root, 'state', 'claude.enc')).unseal(key),
    ).resolves.toBeUndefined();
  });

  it('fails credential revocation closed when its TLS reload fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    let gatewayOptions: ClaudeEgressMtlsGatewayOptions | undefined;
    const reloadTls = vi.fn(() => {
      throw new Error('reload failed');
    });
    const runtime = await startAgentGatewayRuntime(
      runtimeOptions(root, async (options) => {
        gatewayOptions = options;
        return { port: 9443, reloadTls, close: vi.fn(async () => undefined) };
      }),
    );
    runtimes.push(runtime);
    const socketPath = join(root, 'control.sock');
    const key = '6a'.repeat(32);
    await configureAgentGateway(socketPath, configuration(key, 'active-token'));

    await expect(
      configureAgentGateway(socketPath, {
        ...configuration(key),
        revision: 'revoked',
        claude: {
          ...configuration(key).claude,
          credential: { unsealKey: key, accessToken: null },
        },
      }),
    ).rejects.toThrow('control request failed');
    await expect(gatewayOptions?.accessToken('one', plainSocket)).rejects.toThrow(
      'Claude egress has no OAuth token configured',
    );
    expect(runtime.status()).toMatchObject({ revision: 'snapshot', credentialReady: false });
    await expect(
      new AgentGatewaySpill(join(root, 'state', 'claude.enc')).unseal(key),
    ).resolves.toBeUndefined();
  });

  it('rolls back a newly persisted token when listener startup fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    const key = '6a'.repeat(32);
    const runtime = await startAgentGatewayRuntime(
      runtimeOptions(root, async () => {
        throw new Error('listener start failed');
      }),
    );
    runtimes.push(runtime);

    await expect(
      configureAgentGateway(join(root, 'control.sock'), configuration(key, 'rejected-token')),
    ).rejects.toThrow('control request failed');
    expect(runtime.status()).toMatchObject({
      configured: false,
      credentialReady: false,
      listenerReady: false,
    });
    await expect(
      new AgentGatewaySpill(join(root, 'state', 'claude.enc')).unseal(key),
    ).resolves.toBeUndefined();
  });

  it('gives the listener a denial observer so rejected egress leaves a trace', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    let gatewayOptions: ClaudeEgressMtlsGatewayOptions | undefined;
    const runtime = await startAgentGatewayRuntime(
      runtimeOptions(root, async (options: ClaudeEgressMtlsGatewayOptions) => {
        gatewayOptions = options;
        return { port: 9443, reloadTls: vi.fn(), close: vi.fn(async () => undefined) };
      }),
    );
    runtimes.push(runtime);

    await configureAgentGateway(
      join(root, 'control.sock'),
      configuration('6a'.repeat(32), 'shadow-token'),
    );

    expect(gatewayOptions?.onRequestEnd).toBe(logClaudeEgressRequestEnd);
  });

  it('keeps the dormant Codex authority independent and recovers it from encrypted spill', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    const key = '7b'.repeat(32);
    const codexReloadTls = vi.fn();
    const startCodexGateway = vi.fn(async (options: CodexEgressGatewayOptions) => {
      expect(options.listenerAuthority).toBe('verity-agent-gateway:9444');
      expect(options.tls).toMatchObject({
        requestCert: true,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.3',
      });
      return {
        port: 9444,
        reloadTls: codexReloadTls,
        close: vi.fn(async () => undefined),
      };
    });
    const first = await startAgentGatewayRuntime({
      ...runtimeOptions(root, async () => ({
        port: 9443,
        reloadTls: vi.fn(),
        close: vi.fn(async () => undefined),
      })),
      codexPort: 9444,
      codexListenerAuthority: 'verity-agent-gateway:9444',
      codexSpillPath: join(root, 'state', 'codex.enc'),
      startCodexGateway,
    });
    await configureAgentGateway(join(root, 'control.sock'), {
      ...configuration('6a'.repeat(32), 'claude-token'),
      codex: {
        credential: {
          unsealKey: key,
          sourceRevision: '1'.repeat(64),
          authJson: JSON.stringify({
            tokens: {
              access_token: 'codex-access',
              refresh_token: 'codex-refresh',
              account_id: 'account-1',
            },
          }),
        },
      },
    });

    const installedOptions = startCodexGateway.mock.calls.at(-1)?.[0];
    expect(installedOptions?.onRequestEnd).toBe(logCodexEgressRequestEnd);
    await expect(installedOptions?.credential(plainSocket)).resolves.toEqual({
      accessToken: 'codex-access',
      accountId: 'account-1',
    });
    expect(first.status()).toMatchObject({
      codexCredentialReady: true,
      codexListenerReady: true,
      codexPort: 9444,
    });
    await configureAgentGateway(join(root, 'control.sock'), {
      ...configuration('6a'.repeat(32), 'claude-token'),
      revision: 'rotated-codex',
      codex: {
        credential: {
          unsealKey: key,
          sourceRevision: '2'.repeat(64),
          authJson: JSON.stringify({
            tokens: {
              access_token: 'codex-access-2',
              refresh_token: 'codex-refresh-2',
              account_id: 'account-1',
            },
          }),
        },
      },
    });
    await expect(installedOptions?.credential(plainSocket)).resolves.toEqual({
      accessToken: 'codex-access-2',
      accountId: 'account-1',
    });
    expect(startCodexGateway).toHaveBeenCalledOnce();
    expect(codexReloadTls).toHaveBeenLastCalledWith(
      expect.objectContaining({
        requestCert: true,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.3',
      }),
    );
    await first.close();

    const second = await startAgentGatewayRuntime({
      ...runtimeOptions(root, async () => ({
        port: 9443,
        reloadTls: vi.fn(),
        close: vi.fn(async () => undefined),
      })),
      codexPort: 9444,
      codexListenerAuthority: 'verity-agent-gateway:9444',
      codexSpillPath: join(root, 'state', 'codex.enc'),
      startCodexGateway,
    });
    runtimes.push(second);
    await configureAgentGateway(join(root, 'control.sock'), {
      ...configuration('6a'.repeat(32), 'claude-token'),
      codex: { credential: { unsealKey: key, sourceRevision: '2'.repeat(64) } },
    });
    const recoveredOptions = startCodexGateway.mock.calls.at(-1)?.[0];
    await expect(recoveredOptions?.credential(plainSocket)).resolves.toEqual({
      accessToken: 'codex-access-2',
      accountId: 'account-1',
    });
  });

  it('reports healthy for a ready Codex-only configuration', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-runtime-'));
    roots.push(root);
    const runtime = await startAgentGatewayRuntime({
      ...runtimeOptions(root, async () => {
        throw new Error('revoked Claude must not start');
      }),
      codexPort: 9444,
      codexListenerAuthority: 'codex-gateway.internal:9444',
      startCodexGateway: async () => ({
        port: 9444,
        reloadTls: vi.fn(),
        close: vi.fn(async () => undefined),
      }),
    });
    runtimes.push(runtime);

    await configureAgentGateway(join(root, 'control.sock'), {
      ...configuration('6a'.repeat(32)),
      claude: {
        ...configuration('6a'.repeat(32)).claude,
        credential: { unsealKey: '6a'.repeat(32), accessToken: null },
      },
      codex: {
        credential: {
          unsealKey: '7b'.repeat(32),
          sourceRevision: '1'.repeat(64),
          authJson: JSON.stringify({
            tokens: {
              access_token: 'codex-access',
              refresh_token: 'codex-refresh',
              account_id: 'account-1',
            },
          }),
        },
      },
    });

    await expect(health(runtime.healthPort)).resolves.toMatchObject({
      credentialReady: false,
      listenerReady: false,
      codexCredentialReady: true,
      codexListenerReady: true,
    });
  });
});

describe('default Claude egress request log', () => {
  const event = {
    reason: 'policy-rejected',
    status: 403,
    method: 'POST',
    path: '/v1/messages',
    queryParams: ['beta'],
    bytesForwarded: 0,
    durationMs: 12,
    projectId: 'one',
  } as const;

  it('warns with exactly one tagged JSON line for a failure', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      logClaudeEgressRequestEnd({ outcome: 'rejected', ...event });
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        '{"event":"claude-egress","outcome":"rejected","reason":"policy-rejected",' +
          '"status":403,"method":"POST","path":"/v1/messages","queryParams":["beta"],' +
          '"bytesForwarded":0,"durationMs":12,"projectId":"one"}',
      );
      expect(log).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  // Ordinary traffic must not land in the warning stream, or the signal this
  // record exists for drowns in successful turns.
  it('sends a completed request to stdout instead', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      logClaudeEgressRequestEnd({ ...event, outcome: 'completed', reason: 'ok', status: 200 });
      expect(log).toHaveBeenCalledOnce();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });
});

describe('default Codex egress request log', () => {
  const event = {
    reason: 'policy-rejected',
    status: 403,
    method: 'POST',
    path: '/codex/responses',
    bytesForwarded: 0,
    durationMs: 12,
    projectId: 'one',
  } as const;

  it('warns on failures and logs completed or consumer-closed requests', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      logCodexEgressRequestEnd({ outcome: 'rejected', ...event });
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        '{"event":"codex-egress","outcome":"rejected","reason":"policy-rejected",' +
          '"status":403,"method":"POST","path":"/codex/responses","bytesForwarded":0,' +
          '"durationMs":12,"projectId":"one"}',
      );
      logCodexEgressRequestEnd({ ...event, outcome: 'completed', reason: 'ok', status: 200 });
      expect(log).toHaveBeenCalledOnce();
      logCodexEgressRequestEnd({
        ...event,
        outcome: 'consumer-closed',
        reason: 'downstream-closed',
        status: 200,
        bytesForwarded: 42,
      });
      expect(log).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });
});

/** A TLS peer presenting a verified certificate with this fingerprint. */
function peer(fingerprint256: string): TLSSocket {
  return Object.assign(Object.create(TLSSocket.prototype) as TLSSocket, {
    authorized: true,
    getPeerCertificate: () => ({ fingerprint256 }),
  });
}

function configuration(unsealKey: string, accessToken?: string) {
  return {
    revision: 'snapshot',
    claude: {
      tls: { ca: 'ca', cert: 'cert', key: 'key' },
      peerBindings: [{ projectId: 'one', fingerprint256: '1'.repeat(64) }],
      credential: { unsealKey, ...(accessToken === undefined ? {} : { accessToken }) },
    },
  };
}

function runtimeOptions(
  root: string,
  startClaudeGateway: NonNullable<
    Parameters<typeof startAgentGatewayRuntime>[0]['startClaudeGateway']
  >,
): Parameters<typeof startAgentGatewayRuntime>[0] {
  return {
    controlSocketPath: join(root, 'control.sock'),
    healthPort: 0,
    claudePort: 9443,
    claudeListenerAuthority: 'verity-agent-gateway:9443',
    spillPath: join(root, 'state', 'claude.enc'),
    startClaudeGateway,
  };
}

async function health(port: number, expectedStatus = 200): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${String(port)}/healthz`);
  expect(response.status).toBe(expectedStatus);
  return response.json();
}

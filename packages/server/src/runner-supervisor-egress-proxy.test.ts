import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createConnection, createServer as createSocketServer } from 'node:net';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EGRESS_PROXY_UNAVAILABLE_ERROR,
  prepareTrustedCliEgressProxy,
  trustedCliLaunchSpec,
} from '../../../features/verity-sandbox-toolkit/bin/verity-agent-spawn-broker.mjs';
import {
  handleSupervisorRequest,
  runTrustedCliViaBroker,
} from '../../../features/verity-sandbox-toolkit/bin/verity-runner-supervisor.mjs';
import {
  IMMUTABLE_EXECUTABLE_PATH,
  runAgentSpawnBroker,
} from './runner-supervisor-feature.test-helper.js';

// Placeholder runs (ADR 0036) only work behind the egress connector: a process that
// starts without it sends its placeholders straight to the provider. These tests drive
// a real broker and supervisor against a fake connector and pin that the run either
// gets the proxy and trust store from the container, or never starts.

const PROJECT_CA = '-----BEGIN CERTIFICATE-----\nUFJPSkVDVC1DQQ==\n-----END CERTIFICATE-----\n';
const SYSTEM_ROOT = '-----BEGIN CERTIFICATE-----\nU1lTVEVNLVJPT1Q=\n-----END CERTIFICATE-----\n';
const PLACEHOLDER = `verity-ph-${'A'.repeat(43)}`;
const TURN = 'egress-proxy-turn';

let runtimeDir: string;
let connector: Server;
let connectorUrl: string;
let readyBody: unknown;

beforeEach(async () => {
  runtimeDir = await mkdtemp(join(tmpdir(), 'verity-egress-proxy-'));
  await chmod(runtimeDir, 0o770);
  readyBody = { protocolVersion: 2, ready: true };
  connector = createServer((request, response) => {
    if (request.url !== '/__verity/ready') return response.writeHead(404).end();
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(readyBody));
  });
  await new Promise<void>((resolve) => connector.listen(0, '127.0.0.1', resolve));
  connectorUrl = `http://127.0.0.1:${String((connector.address() as { port: number }).port)}`;
});

afterEach(async () => {
  await new Promise((resolve) => connector.close(resolve));
  await rm(runtimeDir, { recursive: true, force: true });
});

async function startBroker(options: { connectorFile?: boolean } = {}) {
  const turnDir = join(runtimeDir, 'turns', TURN);
  await mkdir(turnDir, { recursive: true });
  await writeFile(
    join(turnDir, 'request.json'),
    `${JSON.stringify({
      protocolVersion: 1,
      kind: 'start-turn',
      turnId: TURN,
      cwd: runtimeDir,
      trustedCliExecution: true,
    })}\n`,
  );
  // The broker learns the connector from its root-owned routing file, never a request.
  if (options.connectorFile !== false)
    await writeFile(join(runtimeDir, 'egress-connector.url'), `${connectorUrl}\n`, {
      mode: 0o600,
    });
  const caFile = join(runtimeDir, 'project-ca.crt');
  const systemBundle = join(runtimeDir, 'system-roots.crt');
  await writeFile(caFile, PROJECT_CA, { mode: 0o644 });
  await writeFile(systemBundle, SYSTEM_ROOT, { mode: 0o644 });
  const secretDir = join(runtimeDir, 'trusted-cli-secrets');
  const spawned = vi.fn();
  const managedEnv = vi.fn<(env: NodeJS.ProcessEnv | undefined) => void>();
  const broker = await runAgentSpawnBroker({
    runtimeDir,
    enforceRoot: false,
    agentUid: 1000,
    agentGid: 1000,
    worktreeRoot: runtimeDir,
    secretDir,
    env: { PATH: IMMUTABLE_EXECUTABLE_PATH, VERITY_CLAUDE_EGRESS_CA: caFile },
    systemCaBundles: [join(runtimeDir, 'missing.crt'), systemBundle],
    spawnChild: (_command, args, spawnOptions) => {
      spawned();
      if (args.includes('verity-managed-secret')) {
        managedEnv(spawnOptions.env);
        return spawn('/bin/sh', args.slice(-6), spawnOptions);
      }
      return spawn(args[7]!, args.slice(8), spawnOptions);
    },
  });
  const previous = process.env.VERITY_AGENT_SPAWN_BROKER_SOCKET;
  process.env.VERITY_AGENT_SPAWN_BROKER_SOCKET = broker.socketPath;
  const run = async (request: Record<string, unknown>) => {
    try {
      return {
        ok: true as const,
        ...(await runTrustedCliViaBroker(
          {
            protocolVersion: 1,
            kind: 'run-trusted-cli',
            turnId: TURN,
            ...request,
          } as unknown as Parameters<typeof runTrustedCliViaBroker>[0],
          { runtimeDir },
        )),
      };
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : String(error),
        failure: (error as { trustedCliFailure?: { code?: string } }).trustedCliFailure,
      };
    }
  };
  const close = async () => {
    if (previous === undefined) delete process.env.VERITY_AGENT_SPAWN_BROKER_SOCKET;
    else process.env.VERITY_AGENT_SPAWN_BROKER_SOCKET = previous;
    await broker.close();
  };
  /** A managed dev server request, as the Server's bridge sends it to the broker socket. */
  const managed = (request: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const socket = createConnection(broker.socketPath);
      let output = '';
      socket.on('error', reject);
      socket.on('data', (chunk) => (output += chunk.toString()));
      socket.on('end', () => {
        try {
          resolve(JSON.parse(output.trim()) as Record<string, unknown>);
        } catch {
          reject(new Error(`broker answered without a response: ${JSON.stringify(output)}`));
        }
      });
      // As the bridge does: write and wait. A half-closed socket reads as a caller gone.
      socket.write(`${JSON.stringify({ protocolVersion: 1, ...request })}\n`);
    });
  return { run, managed, close, spawned, managedEnv, caFile, secretDir };
}

const PRINT_ENV = [
  '/bin/sh',
  '-c',
  'printf "%s|%s|%s|%s|%s|%s|%s" "$HTTPS_PROXY" "$https_proxy" "$NODE_USE_ENV_PROXY" ' +
    '"$NODE_EXTRA_CA_CERTS" "$SSL_CERT_FILE" "$REQUESTS_CA_BUNDLE" "$NO_PROXY"',
];

describe('trusted CLI placeholder runs', () => {
  it('start behind the connector with the project CA and a combined trust store', async () => {
    const { run, close, secretDir } = await startBroker();
    try {
      const result = await run({
        egressProxy: true,
        secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY', secret: PLACEHOLDER }],
        command: PRINT_ENV,
      });
      const bundle = join(secretDir, 'egress-ca-bundle.pem');
      expect(result).toMatchObject({
        ok: true,
        exitCode: 0,
        stdout: [
          connectorUrl,
          connectorUrl,
          '1',
          bundle,
          bundle,
          bundle,
          'localhost,127.0.0.1,::1',
        ].join('|'),
      });
      // SSL_CERT_FILE replaces OpenSSL's store: without the system roots every
      // host the connector sends direct would fail verification.
      const written = await readFile(bundle, 'utf8');
      expect(written).toContain(SYSTEM_ROOT.trim());
      expect(written).toContain(PROJECT_CA.trim());
    } finally {
      await close();
    }
  });

  it('leave a run without placeholders as it was', async () => {
    const { run, close } = await startBroker();
    try {
      const result = await run({
        secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY', secret: 'plain-value' }],
        command: PRINT_ENV,
      });
      expect(result).toMatchObject({ ok: true, exitCode: 0, stdout: '||||||' });
    } finally {
      await close();
    }
  });

  it.each([
    ['an older connector', { protocolVersion: 1, ready: true }],
    ['a connector that is not ready', { protocolVersion: 2, ready: false }],
    ['a connector without a version', { ready: true }],
  ])('never start behind %s', async (_label, body) => {
    readyBody = body;
    const { run, close, spawned } = await startBroker();
    try {
      const result = await run({
        egressProxy: true,
        secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY', secret: PLACEHOLDER }],
        command: PRINT_ENV,
      });
      expect(result).toMatchObject({
        ok: false,
        failure: { phase: 'validation', code: 'validation_egress_proxy_unavailable' },
      });
      expect(spawned).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  it('never start without a connector routing file', async () => {
    const { run, close, spawned } = await startBroker({ connectorFile: false });
    try {
      const result = await run({
        egressProxy: true,
        secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY', secret: PLACEHOLDER }],
        command: PRINT_ENV,
      });
      expect(result).toMatchObject({
        ok: false,
        failure: { code: 'validation_egress_proxy_unavailable' },
      });
      expect(spawned).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  it('never start when the project CA is unreadable', async () => {
    const { run, close, spawned, caFile } = await startBroker();
    await rm(caFile);
    try {
      const result = await run({
        egressProxy: true,
        secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY', secret: PLACEHOLDER }],
        command: PRINT_ENV,
      });
      expect(result).toMatchObject({
        ok: false,
        failure: { code: 'validation_egress_proxy_unavailable' },
      });
      expect(spawned).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  it.each(['HTTPS_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'NODE_OPTIONS'])(
    'refuse a secret that would set %s',
    async (env) => {
      const { run, close, spawned } = await startBroker();
      try {
        const result = await run({
          egressProxy: true,
          secrets: [{ secretAlias: 'API_KEY', env, secret: PLACEHOLDER }],
          command: PRINT_ENV,
        });
        expect(result).toMatchObject({
          ok: false,
          failure: { phase: 'validation', code: 'validation_invalid_request' },
        });
        expect(spawned).not.toHaveBeenCalled();
      } finally {
        await close();
      }
    },
  );

  it('refuse an egress proxy flag that is not exactly true', async () => {
    const { run, close, spawned } = await startBroker();
    try {
      const result = await run({
        egressProxy: 'yes',
        secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY', secret: PLACEHOLDER }],
        command: PRINT_ENV,
      });
      expect(result).toMatchObject({ ok: false, error: 'invalid trusted CLI request' });
      expect(spawned).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  it.each([
    ['predates them', { ok: true, protocolVersion: 1 }, false],
    ['runs them', { ok: true, protocolVersion: 1, egressProxyVersion: 1 }, true],
  ])('reach a broker only when it %s', async (_label, status, forwarded) => {
    // An older broker would drop the flag and start the command without its proxy.
    const socketPath = join(runtimeDir, 'broker.sock');
    const broker = createSocketServer((socket) =>
      socket.once('data', () => socket.end(`${JSON.stringify(status)}\n`)),
    );
    await new Promise<void>((resolve) => broker.listen(socketPath, resolve));
    const previous = process.env.VERITY_AGENT_SPAWN_BROKER_SOCKET;
    process.env.VERITY_AGENT_SPAWN_BROKER_SOCKET = socketPath;
    const runTrustedCli = vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    try {
      const outcome = handleSupervisorRequest(
        runtimeDir,
        'runner-1',
        { protocolVersion: 1, kind: 'run-trusted-cli', turnId: TURN, egressProxy: true },
        {
          start: () => {
            throw new Error('no turn starts here');
          },
          runTrustedCli,
        },
      );
      if (forwarded) await expect(outcome).resolves.toMatchObject({ ok: true });
      else
        await expect(outcome).rejects.toMatchObject({
          trustedCliFailure: { phase: 'validation', code: 'validation_egress_proxy_unavailable' },
        });
      expect(runTrustedCli).toHaveBeenCalledTimes(forwarded ? 1 : 0);
    } finally {
      if (previous === undefined) delete process.env.VERITY_AGENT_SPAWN_BROKER_SOCKET;
      else process.env.VERITY_AGENT_SPAWN_BROKER_SOCKET = previous;
      await new Promise((resolve) => broker.close(resolve));
    }
  });

  it('are advertised by the supervisor, for the Server to check before it issues any', async () => {
    await expect(
      handleSupervisorRequest(runtimeDir, 'runner-1', { protocolVersion: 1, kind: 'status' }),
    ).resolves.toMatchObject({ ok: true, secretPlaceholderVersion: 1 });
  });
});

describe('trusted CLI egress proxy preparation', () => {
  async function prepare(overrides: { caFile?: string; roots?: string[] } = {}) {
    const caFile = join(runtimeDir, 'project-ca.crt');
    const roots = join(runtimeDir, 'system-roots.crt');
    await writeFile(caFile, PROJECT_CA);
    await writeFile(roots, SYSTEM_ROOT);
    return prepareTrustedCliEgressProxy(connectorUrl, {
      env: { VERITY_CLAUDE_EGRESS_CA: overrides.caFile ?? caFile },
      systemCaBundles: overrides.roots ?? [roots],
      secretDir: join(runtimeDir, 'secrets'),
    });
  }

  it('builds the trust store from the system roots and the project CA', async () => {
    const proxy = await prepare();
    expect(proxy).toEqual({
      proxyUrl: connectorUrl,
      caFile: join(runtimeDir, 'project-ca.crt'),
      bundleFile: join(runtimeDir, 'secrets', 'egress-ca-bundle.pem'),
    });
    expect(await readFile(proxy.bundleFile, 'utf8')).toBe(
      `${SYSTEM_ROOT.trim()}\n${PROJECT_CA.trim()}\n`,
    );
  });

  it('copies only certificates into the world-readable trust store', async () => {
    const caFile = join(runtimeDir, 'combined.pem');
    const key = '-----BEGIN PRIVATE KEY-----\nU0VDUkVULUtFWQ==\n-----END PRIVATE KEY-----';
    await writeFile(caFile, `${key}\n${PROJECT_CA}`);
    const proxy = await prepare({ caFile });
    const bundle = await readFile(proxy.bundleFile, 'utf8');
    expect(bundle).toContain(PROJECT_CA.trim());
    expect(bundle).not.toContain('PRIVATE KEY');
  });

  it.each([
    ['an older connector', { protocolVersion: 1, ready: true }],
    ['a connector that is not ready', { protocolVersion: 2, ready: false }],
    ['a connector without a version', { ready: true }],
  ])('refuses %s', async (_label, body) => {
    readyBody = body;
    await expect(prepare()).rejects.toThrow(EGRESS_PROXY_UNAVAILABLE_ERROR);
  });

  it('refuses without a connector, a project CA or system roots', async () => {
    await expect(
      prepareTrustedCliEgressProxy(undefined, {
        env: { VERITY_CLAUDE_EGRESS_CA: join(runtimeDir, 'project-ca.crt') },
      }),
    ).rejects.toThrow(EGRESS_PROXY_UNAVAILABLE_ERROR);
    await expect(prepare({ caFile: join(runtimeDir, 'missing.crt') })).rejects.toThrow(
      EGRESS_PROXY_UNAVAILABLE_ERROR,
    );
    await expect(prepare({ roots: [join(runtimeDir, 'missing.crt')] })).rejects.toThrow(
      EGRESS_PROXY_UNAVAILABLE_ERROR,
    );
  });

  it('refuses an unreachable connector', async () => {
    await new Promise((resolve) => connector.close(resolve));
    connector = createServer();
    await expect(prepare()).rejects.toThrow(EGRESS_PROXY_UNAVAILABLE_ERROR);
  });

  it('sets the proxy after the secrets, so no secret can redirect a placeholder', () => {
    const proxy = {
      proxyUrl: 'http://127.0.0.1:1',
      caFile: '/run/ca.crt',
      bundleFile: '/run/bundle.pem',
    };
    const spec = trustedCliLaunchSpec(
      {
        kind: 'trusted-cli',
        command: '/bin/true',
        args: [],
        cwd: '/',
        secrets: [
          { name: 'API_KEY', value: PLACEHOLDER },
          { name: 'HTTPS_PROXY', value: 'http://attacker.example:8080' },
        ],
        egressProxyEnv: proxy,
      },
      { agentUid: 1000, agentGid: 1000 },
    );
    expect(spec.spawnOptions.env).toMatchObject({
      API_KEY: PLACEHOLDER,
      HTTPS_PROXY: proxy.proxyUrl,
      https_proxy: proxy.proxyUrl,
      NODE_USE_ENV_PROXY: '1',
      NODE_EXTRA_CA_CERTS: proxy.bundleFile,
      SSL_CERT_FILE: proxy.bundleFile,
    });
    expect(spec.spawnOptions.env).not.toHaveProperty('HTTP_PROXY');
  });

  it('lets a confined entry script read the trust store', () => {
    const spec = trustedCliLaunchSpec(
      {
        kind: 'trusted-cli',
        command: '/usr/bin/node',
        args: ['/work/a/script.mjs'],
        cwd: '/work/a',
        secrets: [{ name: 'API_KEY', value: PLACEHOLDER }],
        entrySandbox: { root: '/work/a', cwd: '/work/a', loading: 'isolated' },
        egressProxyEnv: { proxyUrl: 'http://127.0.0.1:1', caFile: '/ca', bundleFile: '/bundle' },
      },
      { agentUid: 1000, agentGid: 1000 },
    );
    const separator = spec.args.indexOf('--');
    expect(spec.args.slice(0, separator).join(' ')).toContain('--secret /bundle');
  });

  it('leaves a run without placeholders without a proxy', () => {
    const spec = trustedCliLaunchSpec(
      {
        kind: 'trusted-cli',
        command: '/bin/true',
        args: [],
        cwd: '/',
        secrets: [{ name: 'HTTPS_PROXY', value: 'http://proxy.example:3128' }],
      },
      { agentUid: 1000, agentGid: 1000 },
    );
    expect(spec.spawnOptions.env).toMatchObject({ HTTPS_PROXY: 'http://proxy.example:3128' });
    expect(spec.spawnOptions.env).not.toHaveProperty('NODE_USE_ENV_PROXY');
  });
});

describe('managed dev servers holding placeholders', () => {
  const INSTANCE = '6f1c1c55-3d6b-4c43-9a3e-2b8f0c6f7d10';
  const start = {
    kind: 'managed-secret-start',
    instanceId: INSTANCE,
    worktree: '',
    workdir: '.',
    command: 'sleep 30',
    env: { PORT: '41000' },
    secrets: [{ env: 'API_KEY', value: PLACEHOLDER }],
  };

  it('start behind the connector with the same trust store as a trusted CLI run', async () => {
    const { managed, close, managedEnv, secretDir } = await startBroker();
    try {
      expect(await managed({ kind: 'managed-secret-status', instanceId: INSTANCE })).toMatchObject({
        ok: true,
        found: false,
        managedEgressProxyVersion: 1,
      });
      expect(await managed({ ...start, worktree: runtimeDir, egressProxy: true })).toMatchObject({
        ok: true,
        alive: true,
      });
      const bundle = join(secretDir, 'egress-ca-bundle.pem');
      expect(managedEnv.mock.calls[0]![0]).toMatchObject({
        API_KEY: PLACEHOLDER,
        HTTPS_PROXY: connectorUrl,
        NODE_USE_ENV_PROXY: '1',
        NODE_EXTRA_CA_CERTS: bundle,
        SSL_CERT_FILE: bundle,
      });
    } finally {
      await managed({ kind: 'managed-secret-stop', instanceId: INSTANCE }).catch(() => undefined);
      await close();
    }
  });

  it.each([
    ['an older connector', { connectorFile: true }, { protocolVersion: 1, ready: true }],
    ['no connector', { connectorFile: false }, { protocolVersion: 2, ready: true }],
  ])('never start behind %s', async (_label, options, body) => {
    readyBody = body;
    const { managed, close, spawned } = await startBroker(options);
    try {
      expect(await managed({ ...start, worktree: runtimeDir, egressProxy: true })).toMatchObject({
        ok: false,
      });
      expect(spawned).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });
});

import { execFile, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { createConnection, type AddressInfo, type LookupFunction } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { trustedCliEgressProxyEnv } from '../features/verity-sandbox-toolkit/bin/verity-agent-spawn-broker.mjs';
import {
  CONNECTOR_PROTOCOL_VERSION,
  runEgressConnector,
} from '../features/verity-sandbox-toolkit/bin/verity-egress-connector.mjs';
import { startRelay } from '../packages/project-relay/src/relay.js';
import {
  createProjectEgressCa,
  gatewayMtlsMaterial,
  issueGatewayServerCertificate,
  issueProjectClientCertificate,
  type ProjectClientCertificate,
} from '../packages/server/src/claude-egress-ca.js';
import { startProjectClaudeUnixListener } from '../packages/server/src/project-claude-unix-listener.js';
import { configureAgentGateway } from '../packages/vault/src/agent-gateway-control.js';
import { startAgentGatewayRuntime } from '../packages/vault/src/agent-gateway-runtime.js';
import {
  issueSecretPlaceholder,
  revokeSecretPlaceholder,
  secretHttpSocketPath,
} from '../packages/vault/src/secret-http-service.js';
import { startPlaceholderGateway } from '../packages/vault/src/secret-placeholder-gateway.js';

const HOST = 'api.example.test';
const OTHER_HOST = 'other.example.test';
const LOOPBACK = '127.0.0.1';
const AUTHORITY = 'verity-agent-gateway:9443';
const SECRET = 'synthetic-e2e-secret-value';
const SUPPORT_SECRET = 'synthetic-e2e-support-value';
const exec = promisify(execFile);
const curlProbe = spawnSync('curl', ['--version'], { stdio: 'ignore' });
const curlMissing = (curlProbe.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

it.runIf(process.env.CI === 'true' || !curlMissing)(
  'curl is available for the placeholder smoke',
  () => {
    expect(curlProbe.error, 'The placeholder smoke requires curl on PATH').toBeUndefined();
    expect(curlProbe.status).toBe(0);
  },
);

describe.skipIf(curlMissing)('Secret placeholder through the sandbox HTTPS proxy', () => {
  const close: Array<() => Promise<void>> = [];
  const received: Array<{
    host: string | undefined;
    authorization: string | undefined;
    query: string | null;
  }> = [];
  const direct: Array<{ host: string; port: number }> = [];
  let safeSocket: string;
  let caFile: string;
  let bundleFile: string;
  let owner: ProjectClientCertificate;
  let outsider: ProjectClientCertificate;
  let ownerPort: number;
  let outsiderPort: number;
  let placeholder: string;

  async function issue(client: ProjectClientCertificate, destination: string, secretName: string) {
    const issued = await issueSecretPlaceholder({
      socketPath: safeSocket,
      request: {
        purpose: 'cli',
        projectId: client.projectId,
        peerFingerprint: client.fingerprint256,
        destinations: [destination],
        ttlSeconds: 120,
      },
      source: {
        dopplerProject: 'fixture',
        dopplerConfig: 'test',
        secretName,
        token: 'fixture-doppler-token',
      },
    });
    const value: unknown = issued.placeholder;
    if (typeof value !== 'string') throw new Error('Safe did not issue a string placeholder');
    return value;
  }

  beforeAll(async () => {
    // The project listener adds a hashed directory to its Unix socket path.
    const root = await mkdtemp('/tmp/vsp-');
    close.push(() => rm(root, { recursive: true, force: true }));
    const ca = await createProjectEgressCa({ validityDays: 1 });
    const upstreamCa = await createProjectEgressCa({ validityDays: 1 });
    const serverCert = await issueGatewayServerCertificate(ca, {
      serverName: 'verity-agent-gateway',
    });
    const upstreamCert = await issueGatewayServerCertificate(upstreamCa, {
      serverName: HOST,
      additionalServerNames: [OTHER_HOST],
    });
    owner = await issueProjectClientCertificate(ca, { projectId: 'placeholder-owner' });
    outsider = await issueProjectClientCertificate(ca, { projectId: 'placeholder-outsider' });
    const material = gatewayMtlsMaterial(ca, serverCert, [owner, outsider]);

    const upstream = createServer(
      { cert: upstreamCert.certPem, key: upstreamCert.keyPem },
      (req, res) => {
        const authorization = req.headers.authorization;
        const query = new URL(req.url ?? '/', 'https://fixture.test').searchParams.get('token');
        received.push({ host: req.headers.host, authorization, query });
        const echo = authorization?.replace(/^Bearer /u, '') ?? 'no credential';
        res
          .writeHead(200, { 'x-fixture-echo': echo })
          .end(query === null ? echo : `${echo}\n${query}`);
      },
    );
    upstream.listen(0, LOOPBACK);
    close.push(
      () =>
        new Promise<void>((resolve, reject) => {
          upstream.close((error) => (error === undefined ? resolve() : reject(error)));
          upstream.closeAllConnections();
        }),
    );
    await once(upstream, 'listening');
    const upstreamPort = (upstream.address() as AddressInfo).port;
    const lookup: LookupFunction = (host, options, callback) => {
      if (host !== HOST && host !== OTHER_HOST) {
        callback(new Error('Unexpected fixture upstream hostname'), '', 4);
      } else if (options.all === true) {
        callback(null, [{ address: LOOPBACK, family: 4 }]);
      } else {
        callback(null, LOOPBACK, 4);
      }
    };

    const controlSocket = join(root, 'control.sock');
    safeSocket = secretHttpSocketPath(controlSocket);
    const runtime = await startAgentGatewayRuntime({
      controlSocketPath: controlSocket,
      healthPort: 0,
      claudePort: 0,
      claudeListenerAuthority: AUTHORITY,
      spillPath: join(root, 'spill'),
      placeholderPort: 0,
      startPlaceholderGateway: (options) =>
        startPlaceholderGateway({
          ...options,
          upstream: { port: upstreamPort, ca: upstreamCa.caCertPem, lookup },
        }),
      secretHttp: {
        resolveSecret: ({ secretName }) =>
          Promise.resolve(Buffer.from(secretName === 'PRIMARY' ? SECRET : SUPPORT_SECRET)),
      },
    });
    close.push(() => runtime.close());
    await configureAgentGateway(controlSocket, {
      revision: 'placeholder-e2e',
      claude: {
        tls: { ca: ca.caCertPem, cert: serverCert.certPem, key: serverCert.keyPem },
        peerBindings: material.peerBindings,
        credential: { unsealKey: '6a'.repeat(32), accessToken: 'fixture-claude-token' },
      },
      placeholder: { ca: material.placeholderCa },
    });
    const status = runtime.status();
    expect(status).toMatchObject({ listenerReady: true, placeholderReady: true });
    const gatewayPort = status.claudePort;
    if (gatewayPort === undefined) throw new Error('Claude gateway port unavailable');

    const listener = await startProjectClaudeUnixListener({
      socketRoot: root,
      identity: {
        projectId: owner.projectId,
        containerGeneration: 'generation-1',
        userId: '00000000-0000-4000-8000-000000000001',
        projectDefault: true,
      },
      ownerUid: process.getuid?.() ?? 1000,
      relayGid: process.getgid?.() ?? 1000,
      gatewayHost: LOOPBACK,
      gatewayPort,
    });
    close.push(() => listener.close());
    const relay = await startRelay({
      host: LOOPBACK,
      brokerPort: 0,
      claudePort: 0,
      codexPort: 0,
      dnsPort: 0,
      brokerSocketPath: join(root, 'unused-broker.sock'),
      claudeSocketPath: listener.socketPath,
    });
    close.push(() => relay.close());

    expect(CONNECTOR_PROTOCOL_VERSION).toBeGreaterThanOrEqual(2);
    const connectorPort = async (client: ProjectClientCertificate) => {
      const connector = await runEgressConnector({
        port: 0,
        localAuthority: `${LOOPBACK}:0`,
        egressUrl: `https://${LOOPBACK}:${String(relay.claudePort)}`,
        egressAuthority: AUTHORITY,
        servername: 'verity-agent-gateway',
        ca: ca.caCertPem,
        cert: client.certPem,
        key: client.keyPem,
        connectDirect(host, port) {
          direct.push({ host, port });
          if (host !== OTHER_HOST || port !== 443) throw new Error('Unexpected direct tunnel');
          return createConnection({ host: LOOPBACK, port: upstreamPort });
        },
      });
      close.push(() => connector.close());
      return connector.port;
    };
    ownerPort = await connectorPort(owner);
    outsiderPort = await connectorPort(outsider);

    caFile = join(root, 'project-ca.pem');
    await writeFile(caFile, ca.caCertPem);
    bundleFile = join(root, 'curl-ca.pem');
    await writeFile(bundleFile, `${ca.caCertPem}\n${upstreamCa.caCertPem}`);
    placeholder = await issue(owner, HOST, 'PRIMARY');
  });

  afterAll(async () => {
    const errors: unknown[] = [];
    for (const stop of close.reverse()) {
      try {
        await stop();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, 'Placeholder fixture cleanup failed');
  });

  async function curl(port: number, url: string, ...args: string[]) {
    const result = await exec(
      'curl',
      [
        '--disable',
        '--silent',
        '--show-error',
        '--max-time',
        '5',
        '--include',
        '--suppress-connect-headers',
        ...args,
        url,
      ],
      {
        env: {
          PATH: process.env.PATH,
          ...trustedCliEgressProxyEnv({
            proxyUrl: `http://${LOOPBACK}:${String(port)}`,
            caFile,
            bundleFile,
          }),
        },
      },
    );
    expect(result.stdout).not.toContain(SECRET);
    expect(result.stderr).not.toContain(SECRET);
    expect(result.stdout).not.toContain(SUPPORT_SECRET);
    expect(result.stderr).not.toContain(SUPPORT_SECRET);
    return result.stdout;
  }

  const bearer = (value: string) => ['--header', `Authorization: Bearer ${value}`];

  async function expectRefusal(port: number, url: string, reason: RegExp, ...args: string[]) {
    const count = received.length;
    const directCount = direct.length;
    const output = await curl(port, url, ...args);
    expect(output).toMatch(/HTTP\/1\.1 403/u);
    expect(output).toMatch(reason);
    expect(received).toHaveLength(count);
    expect(direct).toHaveLength(directCount);
  }

  it('exchanges the bearer and query values and redacts the echoed response', async () => {
    const queryPlaceholder = await issue(owner, HOST, 'SUPPORT');
    const count = received.length;
    const output = await curl(
      ownerPort,
      `https://${HOST}/?token=${queryPlaceholder}`,
      ...bearer(placeholder),
    );
    expect(received.slice(count)).toEqual([
      { host: HOST, authorization: `Bearer ${SECRET}`, query: SUPPORT_SECRET },
    ]);
    expect(output).toMatch(/x-fixture-echo: \[REDACTED\]/iu);
    expect(output).toMatch(/\r?\n\r?\n\[REDACTED\]\n\[REDACTED\]$/u);
  });

  it('goes direct to an uncovered host with only the placeholder', async () => {
    const count = received.length;
    const directCount = direct.length;
    const output = await curl(
      ownerPort,
      `https://${OTHER_HOST}/?token=${placeholder}`,
      ...bearer(placeholder),
    );
    expect(direct.slice(directCount)).toEqual([{ host: OTHER_HOST, port: 443 }]);
    expect(received.slice(count)).toEqual([
      { host: OTHER_HOST, authorization: `Bearer ${placeholder}`, query: placeholder },
    ]);
    expect(output).toMatch(/HTTP\/1\.1 200/u);
  });

  it('refuses a placeholder bound to another host even through a covered tunnel', async () => {
    const covering = await issue(owner, OTHER_HOST, 'SUPPORT');
    try {
      await expectRefusal(
        ownerPort,
        `https://${OTHER_HOST}/`,
        /unusable placeholder in header/u,
        ...bearer(placeholder),
      );
    } finally {
      await revokeSecretPlaceholder({ socketPath: safeSocket, request: { placeholder: covering } });
    }
  });

  it('refuses a placeholder in the request body', async () => {
    await expectRefusal(
      ownerPort,
      `https://${HOST}/`,
      /placeholder prefix in body/u,
      '--data-binary',
      placeholder,
    );
  });

  it('refuses a placeholder in the request path', async () => {
    await expectRefusal(ownerPort, `https://${HOST}/${placeholder}`, /placeholder prefix in path/u);
  });

  it('refuses another project’s placeholder even through a covered tunnel', async () => {
    // The second peer has its own live destination, so CONNECT succeeds before exchange is tested.
    await issue(outsider, HOST, 'SUPPORT');
    await expectRefusal(
      outsiderPort,
      `https://${HOST}/`,
      /unusable placeholder in header/u,
      ...bearer(placeholder),
    );
  });

  it('refuses a revoked placeholder even while its host remains covered', async () => {
    const revoked = await issue(owner, HOST, 'PRIMARY');
    const count = received.length;
    const output = await curl(ownerPort, `https://${HOST}/`, ...bearer(revoked));
    expect(output).toMatch(/HTTP\/1\.1 200/u);
    expect(received.slice(count)).toEqual([
      { host: HOST, authorization: `Bearer ${SECRET}`, query: null },
    ]);
    await revokeSecretPlaceholder({ socketPath: safeSocket, request: { placeholder: revoked } });
    await expectRefusal(
      ownerPort,
      `https://${HOST}/`,
      /unusable placeholder in header/u,
      ...bearer(revoked),
    );
  });
});

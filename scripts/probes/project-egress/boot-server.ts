/** Disposable boot fixture: the real EmbeddedServer with persistent test PostgreSQL. */
import assert from 'node:assert/strict';
import { EventStore } from '../../../packages/store/src/store.js';
import { createPostgresDb, migrateToLatest } from '../../../packages/store/src/db.js';
import { migrationProvider } from '../../../packages/store/src/migrations.js';
import { existsSync } from 'node:fs';
import { readFile, appendFile } from 'node:fs/promises';
import {
  buildEmbeddedServer,
  type EmbeddedServerConfig,
} from '../../../packages/server/src/embedded.js';
import { createDockerClient } from '../../../packages/server/src/docker.js';
import { createProjectEgressHostClient } from '../../../packages/server/src/project-egress-host-client.js';
import { ProjectEgressLifecycle } from '../../../packages/server/src/project-egress-lifecycle.js';
import { startAgentGatewayRuntime } from '../../../packages/vault/src/agent-gateway-runtime.js';
import { holdReconnect } from './boot-reconnect-hold.js';

assert.equal(process.env.PROJECT_EGRESS_DISPOSABLE, 'yes');
const root = '/var/lib/verity-egress-fixture';
const config = JSON.parse(await readFile(`${root}/config.json`, 'utf8')) as {
  runnerImage: string;
  relayImage: string;
  dataRoot: string;
  gatewayKey: string;
  controlToken: string;
};
const gatewaySocket = `${root}/gateway.sock`;
if (process.argv[2] === 'gateway') {
  const gateway = await startAgentGatewayRuntime({
    controlSocketPath: gatewaySocket,
    healthPort: 9080,
    healthHost: '127.0.0.1',
    claudePort: 9443,
    claudeHost: '127.0.0.1',
    claudeListenerAuthority: 'verity-agent-gateway:9443',
    spillPath: `${root}/gateway.spill`,
    codexPort: 9444,
    codexHost: '127.0.0.1',
    codexListenerAuthority: 'verity-agent-gateway:9444',
  });
  process.on('SIGTERM', () => {
    void gateway.close().then(() => process.exit(0));
  });
} else if (process.argv[2] === 'readmit') {
  // Trusted host-side event driver uses the same authenticated lifecycle client;
  // it cannot inject a policy, address, listener, credential or container profile.
  const command = createProjectEgressHostClient({
    socketPath: '/run/verity-egress/control.sock',
    token: (await readFile('/etc/verity-egress/control.key', 'utf8')).trim(),
  });
  const state = JSON.parse(await readFile('/var/lib/verity-egress/registry.json', 'utf8')) as {
    records: {
      retired: boolean;
      binding: { projectId: string; generation: string };
      containers: { sandbox: string; relay: string };
    }[];
  };
  for (const record of state.records.filter((record) => !record.retired)) {
    const reference = {
      projectId: record.binding.projectId,
      generation: record.binding.generation,
    };
    await command({ operation: 'prepare', ...reference });
    for (const role of ['relay', 'sandbox'] as const) {
      await command({
        operation: 'start',
        ...reference,
        role,
        containerId: record.containers[role],
      });
    }
    await command({ operation: 'connect', ...reference });
  }
} else {
  assert.equal(process.argv[2], 'server');
  const docker = createDockerClient({ baseUrl: 'unix:///var/run/docker.sock' });
  const command = createProjectEgressHostClient({
    socketPath: '/run/verity-egress/control.sock',
    token: config.controlToken,
  });
  // This fixture proves protected boot recovery. Enable it before the Server
  // provisions its first project; production deliberately defaults to off.
  const credentials = process.env.CREDENTIALS_DIRECTORY;
  assert.ok(credentials, 'Missing systemd database credential');
  const databaseUrl = (await readFile(`${credentials}/database-url`, 'utf8')).trim();
  const db = createPostgresDb(databaseUrl);
  await migrateToLatest(db, migrationProvider);
  await new EventStore(db).updateVeritySettings({ projectEgressEnabled: true });
  const serverConfig: EmbeddedServerConfig = {
    openDatabase: () => db,
    logger: true,
    dataDir: `${root}/database`,
    dataVolume: 'verity-boot-data',
    dataVolumeRoot: config.dataRoot,
    secretMaterializationRoot: `${config.dataRoot}/secrets`,
    hostCloneRoot: `${config.dataRoot}/projects`,
    workspacesDir: `${config.dataRoot}/workspaces`,
    dockerBaseUrl: 'unix:///var/run/docker.sock',
    projectEgress: new ProjectEgressLifecycle(
      holdReconnect(command, () => existsSync(`${root}/hold-reconnect`)),
      docker,
    ),
    projectRelayImage: config.relayImage,
    projectRelayGid: 1102,
    defaultProjectImage: config.runnerImage,
    runnerSupervisor: true,
    runnerSupervisorTrustedDefaultImage: true,
    runnerRuntimeGid: 1101,
    runnerSupervisorReconcileIntervalMs: 1000,
    sandboxMemoryBytes: 768 * 1024 * 1024,
    sandboxPidsLimit: 256,
    agentSeedHostPath: '/opt/verity-fixture/agent-seed',
    claudeEgressGatewayUrl: 'https://verity-agent-gateway:9443',
    codexEgressGatewayUrl: 'https://verity-agent-gateway:9444',
    claudeConnectorPort: 9444,
    agentGatewayUrl: 'https://verity-agent-gateway:9443',
    agentGatewayClaudePort: 9443,
    agentGatewayControlSocket: gatewaySocket,
    agentGatewayUnsealKey: config.gatewayKey,
    dockerGc: false,
    transcriptSweep: 'off',
  };
  const server = await buildEmbeddedServer(serverConfig);
  // Observe completion of the actual authenticated handler, including a committed
  // request whose TCP response was lost. Client acknowledgements alone undercount.
  server.app.addHook('onResponse', async (request, reply) => {
    if (request.url !== '/internal/project/memory' || reply.statusCode !== 200) return;
    const body = request.body as { text?: unknown } | undefined;
    const phase =
      typeof body?.text === 'string' ? /^boot-poll-([a-z-]+)\n$/u.exec(body.text)?.[1] : undefined;
    if (phase !== undefined) {
      await appendFile(
        `${root}/broker-receipts.jsonl`,
        JSON.stringify({
          phase,
          time_ns: (BigInt(Date.now()) * 1_000_000n).toString(),
        }) + '\n',
      );
    }
  });
  await server.app.listen({ host: '127.0.0.1', port: 9000 });
  process.on('SIGTERM', () => {
    void server.close({ preserveProjectRelays: true }).then(() => process.exit(0));
  });
}

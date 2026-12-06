import { hostname } from 'node:os';
import { join } from 'node:path';
import type { DockerClient } from './docker.js';
import type { EmbeddedServerConfig } from './embedded-types.js';
import { SERVER_COMPAT } from './self-update/compat.js';
import { openBackupRuntime, type BackupRuntimeOptions } from './backup/runtime.js';
import { createSafeKeyEscrowSync, type SafeKeyEscrowRecords } from './backup/safe-key-escrow.js';
import { secretHttpSocketPath } from '@verity/vault';

export async function createEmbeddedBackup(ctx: {
  config: Pick<
    EmbeddedServerConfig,
    'databaseUrl' | 'dataVolumeRoot' | 'agentGatewayControlSocket'
  >;
  projectDocker: DockerClient | undefined;
  eventStore: BackupRuntimeOptions['store'] & { safeKeyEscrow: SafeKeyEscrowRecords };
}) {
  const { config, projectDocker, eventStore } = ctx;
  const safeKeyEscrow =
    config.agentGatewayControlSocket === undefined
      ? undefined
      : createSafeKeyEscrowSync({
          socketPath: secretHttpSocketPath(config.agentGatewayControlSocket),
          records: eventStore.safeKeyEscrow,
          log: (message) => {
            console.warn(message);
          },
        });
  const backupArchitecture =
    process.arch === 'x64' ? 'amd64' : process.arch === 'arm64' ? 'arm64' : undefined;
  return config.databaseUrl && config.dataVolumeRoot && projectDocker && backupArchitecture
    ? await openBackupRuntime({
        probe: {
          docker: projectDocker,
          network: 'verity-net',
          tufCachePath: join(config.dataVolumeRoot, 'backup-state', 'tuf-cache'),
        },
        root: config.dataVolumeRoot,
        databaseUrl: config.databaseUrl,
        currentImage: async () => (await projectDocker.inspectContainer(hostname())).image,
        architecture: backupArchitecture,
        release: SERVER_COMPAT.serverVersion,
        schema: SERVER_COMPAT.schema.current,
        store: eventStore,
        safeKeyEscrow,
        onError: () => {
          console.warn('verity: backup operation unavailable; queued revocations remain durable');
        },
      })
    : undefined;
}

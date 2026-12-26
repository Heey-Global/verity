import { hostname } from 'node:os';
import { join } from 'node:path';
import type { DockerClient } from './docker.js';
import type { EmbeddedServerConfig } from './embedded-types.js';
import { SERVER_COMPAT } from './self-update/compat.js';
import { RemoteBackupError } from './backup/remote/contract.js';
import { openBackupRuntime, type BackupRuntimeOptions } from './backup/runtime.js';
import { createSafeKeyEscrowSync, type SafeKeyEscrowRecords } from './backup/safe-key-escrow.js';
import { secretHttpSocketPath } from '@verity/vault';
import type { UplinkControlClient } from './uplink-control-client.js';

export async function createEmbeddedBackup(ctx: {
  config: Pick<
    EmbeddedServerConfig,
    'databaseUrl' | 'dataVolumeRoot' | 'agentGatewayControlSocket'
  >;
  projectDocker: DockerClient | undefined;
  eventStore: BackupRuntimeOptions['store'] & { safeKeyEscrow: SafeKeyEscrowRecords };
  uplinkControl?:
    | Pick<
        UplinkControlClient,
        'backupGranted' | 'backupToken' | 'checkEntitlements' | 'diagnostics'
      >
    | undefined;
}) {
  const { config, projectDocker, eventStore, uplinkControl } = ctx;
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
        uplink: uplinkControl && {
          granted: () => uplinkControl.backupGranted(),
          // As for team sharing: a check while reconnecting would replace the reconnect
          // loop, and one after a refused key would dial it again unasked.
          check: (asked) => {
            const { control } = uplinkControl.diagnostics();
            return control === 'idle' || (asked && control === 'rejected')
              ? uplinkControl.checkEntitlements()
              : Promise.resolve();
          },
          token: (repositoryId) => uplinkControl.backupToken(repositoryId),
        },
        onError: (error) => {
          // Fixed text only; other errors may name files.
          if (error instanceof RemoteBackupError) console.warn(`verity: ${error.message}`);
          else
            console.warn('verity: backup operation unavailable; queued revocations remain durable');
        },
      })
    : undefined;
}

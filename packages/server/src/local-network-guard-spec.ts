import type { ContainerSpec } from './docker.js';

// Without runtime imports, so scripts/probes/local-network can run the guard as created here.
export const GUARD_NAME = 'verity-local-network-guard';
export const GUARD_LABEL = 'verity.component';
export const GUARD_COMPONENT = 'local-network-guard';
/** Which installation the guard answers to; a host has one guard. */
export const GUARD_OWNER_LABEL = 'verity.data-volume';
/** Below the Server's data volume; the guard sees this directory and nothing else of it. */
export const GUARD_DIRECTORY = 'local-network';
const GUARD_MOUNT = '/run/verity-local-network';
const GUARD_HOST_ROOT = '/host';

export function guardContainerSpec(options: {
  image: string;
  dataVolume: string;
  gid: number;
}): ContainerSpec {
  return {
    image: options.image,
    name: GUARD_NAME,
    entrypoint: ['node', '/app/packages/server/dist/local-network-guard-main.js'],
    command: [],
    // The group shares the socket directory with the Server; root owns nothing else in reach.
    user: `0:${String(options.gid)}`,
    network: 'host',
    restartPolicy: 'unless-stopped',
    readOnlyRootfs: true,
    capDrop: ['ALL'],
    capAdd: ['NET_ADMIN'],
    securityOpt: ['no-new-privileges=true'],
    pidsLimit: 64,
    memoryBytes: 128 * 1024 * 1024,
    volumeMounts: [{ volume: options.dataVolume, target: GUARD_MOUNT, subpath: GUARD_DIRECTORY }],
    // Only what the boot unit needs; see writeBootRules in local-network-guard-main.ts.
    binds: [
      `/etc/systemd/system:${GUARD_HOST_ROOT}/etc/systemd/system`,
      `/etc/verity-local-network:${GUARD_HOST_ROOT}/etc/verity-local-network`,
      `/run/systemd:${GUARD_HOST_ROOT}/run/systemd:ro`,
      '/etc/resolv.conf:/host/etc/resolv.conf:ro',
      `/etc/docker:${GUARD_HOST_ROOT}/etc/docker:ro`,
      `/usr/sbin:${GUARD_HOST_ROOT}/usr/sbin:ro`,
    ],
    env: [
      `VERITY_LOCAL_NETWORK_DIR=${GUARD_MOUNT}`,
      `VERITY_LOCAL_NETWORK_HOST_ROOT=${GUARD_HOST_ROOT}`,
      'NODE_OPTIONS=--max-old-space-size=48',
    ],
    labels: { [GUARD_LABEL]: GUARD_COMPONENT, [GUARD_OWNER_LABEL]: options.dataVolume },
  };
}

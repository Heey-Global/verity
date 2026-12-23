import { join } from 'node:path';
import { requestRunnerSupervisor } from '@verity/session';
import { readAgentGatewayStatus } from '@verity/vault';
import { CONTROL_PLANE_PROJECT_ID } from './control-plane-project.js';

export async function controlProviderAccountsAvailable(config: {
  runnerSupervisor?: boolean | undefined;
  dataVolumeRoot?: string | undefined;
  agentGatewayControlSocket?: string | undefined;
}): Promise<boolean> {
  if (
    config.runnerSupervisor !== true ||
    config.dataVolumeRoot === undefined ||
    config.agentGatewayControlSocket === undefined
  )
    return false;
  const socket = join(
    config.dataVolumeRoot,
    'runners',
    CONTROL_PLANE_PROJECT_ID,
    'supervisor.sock',
  );
  try {
    const [runner, gateway] = await Promise.all([
      requestRunnerSupervisor(socket, { kind: 'status' }, 1_000),
      readAgentGatewayStatus(config.agentGatewayControlSocket),
    ]);
    return runner.controlProviderAccounts === true && gateway.controlProviderAccounts === true;
  } catch {
    return false;
  }
}

import { ProjectEgressHealthError } from '../../../packages/server/src/project-egress-health.js';
import type {
  ProjectEgressHostRequest,
  ProjectEgressHostResponse,
} from '../../../packages/server/src/project-egress-host.js';

type HostCommand = (
  input: ProjectEgressHostRequest,
  deadline?: number,
) => Promise<ProjectEgressHostResponse>;

/** The live Server deliberately reconnects a restored binding a few seconds after
 * the controller restarts. While `held`, it cannot reach the operations that grant
 * transport, so a request handled after the revocation bound is a real leak and not
 * that reconnect. Everything else, including revocation, still reaches the host. */
export function holdReconnect(command: HostCommand, held: () => boolean): HostCommand {
  return async (input, deadline) => {
    if ((input.operation === 'connect' || input.operation === 'start') && held())
      throw new ProjectEgressHealthError('service_unreachable', {
        operation: input.operation,
        rejectedBeforeDispatch: true,
      });
    return command(input, deadline);
  };
}

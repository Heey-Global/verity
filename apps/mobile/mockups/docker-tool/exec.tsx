import { PinnedApproval } from './parts';

export default function DockerExecMockup() {
  return (
    <PinnedApproval
      input={{ operation: 'exec', container: 'verity-server', command: ['node', '--version'] }}
    />
  );
}

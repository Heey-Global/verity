import { PinnedApproval } from './parts';

export default function DockerLogsMockup() {
  return (
    <PinnedApproval input={{ operation: 'read_logs', container: 'verity-server', tail: 200 }} />
  );
}

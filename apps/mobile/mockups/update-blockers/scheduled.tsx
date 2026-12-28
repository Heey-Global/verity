import { action, SandboxUpdate } from './parts';
export default function Scheduled() {
  return (
    <SandboxUpdate
      update={{
        title: 'Update scheduled',
        detail: 'Tonight between 03:00 and 05:00 server time.',
        action: action('Update now'),
      }}
    />
  );
}

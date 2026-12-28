import { action, SandboxUpdate } from './parts';
export default function Idle() {
  return (
    <SandboxUpdate
      update={{
        title: 'Update scheduled',
        detail: 'Verity updates as soon as nothing is running in this project.',
        action: action('Update now'),
      }}
    />
  );
}

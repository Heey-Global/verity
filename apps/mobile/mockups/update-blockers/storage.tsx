import { action, SandboxUpdate } from './parts';
export default function Storage() {
  return (
    <SandboxUpdate
      update={{
        title: 'Update failed',
        detail:
          'The server doesn’t have enough free space to build the new version. Your current sandbox keeps running.',
        action: action('Free space'),
        diagnostics: '12 GiB free · 20 GiB needed',
      }}
    />
  );
}

import { action, SandboxUpdate } from './parts';
export default function Unconfirmed() {
  return (
    <SandboxUpdate
      update={{
        title: 'Couldn’t confirm project activity',
        detail:
          'Verity checked for 10 minutes and did not start the update. Your sandbox keeps running as before.',
        action: action('Check again'),
        diagnostics: '19:35 · Dev server status did not answer · The sandbox was not replaced',
      }}
    />
  );
}

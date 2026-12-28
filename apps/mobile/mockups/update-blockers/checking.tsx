import { action, SandboxUpdate } from './parts';
export default function Checking() {
  return (
    <SandboxUpdate
      update={{
        title: 'Waiting for activity check…',
        detail:
          'Verity is making sure nothing is running. The update then starts on its own, and your sandbox keeps running until then.',
        action: action('Checking…', true),
        diagnostics:
          'Attempt 3 of 5 · Next check in 4 seconds · Dev server status not confirmed yet',
      }}
    />
  );
}

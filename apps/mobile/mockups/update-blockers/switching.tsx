import { SandboxUpdate } from './parts';
export default function Switching() {
  return (
    <SandboxUpdate
      status="Switching"
      locked
      update={{
        title: 'Switching to new version',
        detail:
          'The sandbox is restarting. This usually takes about a minute. Your dev servers restart afterwards.',
      }}
      hint="Pause and Rebuild are available again after the switch."
    />
  );
}

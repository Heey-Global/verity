import { SandboxUpdate } from './parts';
export default function Queued() {
  return (
    <SandboxUpdate
      update={{
        title: 'Queued · 2 of 5',
        detail: 'One build is ahead of yours. You can keep working.',
      }}
      hint="Pause or Rebuild replaces this update after you confirm."
    />
  );
}

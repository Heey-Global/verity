import { SandboxUpdate } from './parts';
export default function Building() {
  return (
    <SandboxUpdate
      update={{
        title: 'Building new version',
        detail: '6 min elapsed · about 4 min left. You can keep working in the current version.',
      }}
      hint="Pause or Rebuild replaces this update after you confirm."
    />
  );
}

import { SandboxUpdate } from './parts';
export default function Updated() {
  return (
    <SandboxUpdate
      update={{
        title: 'Updated to v4.142.1',
        detail:
          'Today at 19:42 · “Website” and “API” are running again. Preview links are unchanged.',
      }}
    />
  );
}

import { action, SandboxUpdate } from './parts';
export default function Failed() {
  return (
    <SandboxUpdate
      update={{
        title: 'Update failed',
        detail: 'The new version couldn’t be built. Your current sandbox keeps running.',
        action: action('Retry update'),
        diagnostics: '19:38 · Build step 4 of 7 · Package download timed out after three attempts',
      }}
    />
  );
}

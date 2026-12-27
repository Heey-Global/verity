import { Home } from '../update-flow/homeParts';
export default function HomeFailed() {
  return (
    <Home
      projectStatus="Sandbox update failed"
      attention={{
        title: 'Sandbox update failed',
        detail: 'The new version couldn’t be built. The current sandbox keeps running.',
        action: 'View update',
      }}
    />
  );
}

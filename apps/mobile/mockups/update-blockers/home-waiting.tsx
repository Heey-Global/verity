import { Home } from '../update-flow/homeParts';
export default function HomeWaiting() {
  return (
    <Home
      projectStatus="Update waiting"
      attention={{
        title: 'Sandbox update waiting',
        detail: '“Review cluster permissions” has kept the update waiting for more than an hour.',
        action: 'View update',
        intent: 'optional',
      }}
    />
  );
}

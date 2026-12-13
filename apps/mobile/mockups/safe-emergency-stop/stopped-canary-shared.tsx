import { SecretsWithStop } from './parts';

export default function StoppedCanarySharedMockup() {
  return <SecretsWithStop stop={{ kind: 'canary-shared' }} />;
}

import { SecretsWithStop } from './parts';

export default function StoppedCanaryMockup() {
  return <SecretsWithStop stop={{ kind: 'canary' }} />;
}

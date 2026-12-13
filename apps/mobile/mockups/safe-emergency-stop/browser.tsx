import { SecretsWithStop } from './parts';

export default function BrowserMockup() {
  return <SecretsWithStop stop={{ kind: 'canary' }} browser />;
}

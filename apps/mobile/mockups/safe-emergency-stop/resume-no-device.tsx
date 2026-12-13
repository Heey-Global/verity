import { SecretsWithStop } from './parts';

export default function ResumeNoDeviceMockup() {
  return <SecretsWithStop stop={{ kind: 'manual' }} deviceReady={false} />;
}

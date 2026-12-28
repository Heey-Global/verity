import { SandboxUpdate, waitingForSession } from './parts';
export default function Session() {
  return <SandboxUpdate update={waitingForSession} activity="mixed" />;
}

import { SandboxUpdate, waitingForServers } from './parts';
export default function Servers() {
  return <SandboxUpdate update={waitingForServers} activity="servers" />;
}

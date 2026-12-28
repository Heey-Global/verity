import { Confirm, SandboxUpdate, waitingForServers } from './parts';
export default function ServersConfirm() {
  return (
    <SandboxUpdate update={waitingForServers} activity="servers">
      <Confirm
        title="Update now and restart dev servers?"
        message="Both go offline during the update. “Website” starts again on its own. “API” uses protected secrets and needs your approval first. Preview links stay the same."
        label="Update & restart"
      />
    </SandboxUpdate>
  );
}

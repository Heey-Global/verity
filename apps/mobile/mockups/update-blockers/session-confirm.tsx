import { Confirm, SandboxUpdate, waitingForSession } from './parts';
export default function SessionConfirm() {
  return (
    <SandboxUpdate update={waitingForSession} activity="mixed">
      <Confirm
        title="Stop & update now?"
        message="The agent in “Improve navigation” stops, and its current response may be incomplete. Both dev servers go offline. “Website” starts again on its own; “API” needs your approval first."
        label="Stop & update"
      />
    </SandboxUpdate>
  );
}

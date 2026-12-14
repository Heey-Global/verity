import { NetworkApprovalPrompt } from '../../components/NetworkApprovalPrompt';
import { Text } from '../../components/ui';
import { Session, UserMessage, VerityMessage } from '../wiki-maintenance/parts';
import { pendingPolicy, projectId, sampleClient, sessionId } from './parts';

const client = sampleClient(pendingPolicy);

export default function ApprovalCard() {
  return (
    <Session>
      <UserMessage>Install the dependencies and run the tests.</UserMessage>
      <VerityMessage>
        <Text>
          The project’s network protection blocked registry.npmjs.org on port 443 (HTTPS). I asked
          for access and will continue automatically once you allow it.
        </Text>
      </VerityMessage>
      <NetworkApprovalPrompt client={client} projectId={projectId} sessionId={sessionId} />
    </Session>
  );
}

import { Button, Text } from '../../components/ui';
import { ignore, OpenedFrame, ProblemContent } from './parts';

/** Shown in place of the app when it does not start or stops answering. */
export default function Problem() {
  return (
    <OpenedFrame>
      <ProblemContent>
        <Text variant="title">Shop isn’t working</Text>
        <Text variant="body" tone="muted">
          The agent can look at the error and fix it.
        </Text>
        <Button label="Ask the agent to fix it" icon="message-circle" onPress={ignore} fullWidth />
        <Button label="Try again" icon="rotate-cw" variant="secondary" onPress={ignore} fullWidth />
      </ProblemContent>
    </OpenedFrame>
  );
}

import { memo, type ComponentType } from 'react';
import { useAssistantSessionId } from '../../lib/verityConversation';
import { Text } from '../ui';

/** Both direct navigation and the wide session pane share this entry point. */
export function guardAssistantSession<Props extends { sessionId: string }>(
  Chat: ComponentType<Props>,
) {
  return memo(function GuardedSessionChat(props: Props) {
    const assistantId = useAssistantSessionId();
    if (assistantId === props.sessionId) {
      return <Text variant="bodySmall">Open the floating V to talk to Verity.</Text>;
    }
    return <Chat {...props} />;
  });
}

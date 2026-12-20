import { memo, useEffect, useState, type ComponentType } from 'react';
import { VerityApiError, type VerityClient } from '@verity/mobile';
import { useAssistantSessionId } from '../../lib/verityConversation';
import { Button, Text } from '../ui';

type Access = 'checking' | 'open' | 'assistant' | 'unavailable';

/** Both direct navigation and the wide session pane share this entry point. */
export function guardAssistantSession<Props extends { sessionId: string; client: VerityClient }>(
  Chat: ComponentType<Props>,
) {
  function CheckedChat(props: Props) {
    const assistantId = useAssistantSessionId();
    const [access, setAccess] = useState<{ client: VerityClient; value: Access }>();
    const [attempt, setAttempt] = useState(0);
    const { client, sessionId } = props;

    useEffect(() => {
      if (assistantId !== null) {
        setAccess(undefined);
        return;
      }
      let active = true;
      void client.assistantSettings().then(
        (settings) => {
          if (active)
            setAccess({
              client,
              value: settings.enabled && settings.sessionId === sessionId ? 'assistant' : 'open',
            });
        },
        (error: unknown) => {
          // A non-administrator has no access to the assistant session.
          if (active)
            setAccess({
              client,
              value:
                error instanceof VerityApiError && error.status === 403 ? 'open' : 'unavailable',
            });
        },
      );
      return () => {
        active = false;
      };
    }, [assistantId, attempt, client, sessionId]);

    const current =
      assistantId !== null
        ? assistantId === sessionId
          ? 'assistant'
          : 'open'
        : access?.client === client
          ? access.value
          : 'checking';
    if (current === 'assistant') {
      return <Text variant="bodySmall">Open the floating V to talk to Verity.</Text>;
    }
    if (current === 'unavailable') {
      return (
        <Button
          label="Retry opening session"
          onPress={() => {
            setAccess(undefined);
            setAttempt((next) => next + 1);
          }}
        />
      );
    }
    if (current === 'checking') return <Text variant="bodySmall">Opening session…</Text>;
    return <Chat {...props} />;
  }

  return memo(function GuardedSessionChat(props: Props) {
    return <CheckedChat key={props.sessionId} {...props} />;
  });
}

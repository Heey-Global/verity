import { SessionBanner } from '../../components/session/SessionBanner';
import { Text } from '../../components/ui';
import { ignore, SessionScreen, UserMessage } from './parts';

/** The existing limit banner, offering another account that still has room. */
export default function ChatLimitMockup() {
  return (
    <SessionScreen
      chip="Opus 5.5 · Max 20x"
      banner={
        <SessionBanner
          tone="danger"
          text="Claude 5-hour limit reached on Max 20x — resets at 14:00"
          action={{ label: 'Use Pro', onPress: ignore }}
        />
      }
    >
      <UserMessage>Can you split the token refresh out of the login screen?</UserMessage>
      <Text variant="body">
        Sure. I’ll move the refresh into its own hook and keep the screen presentational.
      </Text>
      <UserMessage>Now add tests for the new hook.</UserMessage>
    </SessionScreen>
  );
}

import { EngineSwitcherSheet } from '../../components/session/SessionSwitchers';
import { Text } from '../../components/ui';
import { ignore, SessionScreen, UserMessage } from './parts';

const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'codex/default'];

/** The chat's “Switch model” sheet with the person's Claude accounts under the Claude models. */
export default function ChatModelMockup() {
  return (
    <SessionScreen
      chip="Opus 5.5 · Max 20x"
      overlay={
        <EngineSwitcherSheet
          loading={false}
          error={undefined}
          models={MODELS}
          modelOrder={MODELS}
          moreModels={[]}
          selected="claude-opus-5-5"
          busy={false}
          rateLimitNotice={null}
          accounts={{
            engine: 'Claude',
            items: [
              { id: 'max20', label: 'Max 20x · Managed', selected: true, limitReached: false },
              { id: 'max5', label: 'Max 5x · Managed', selected: false, limitReached: true },
              { id: 'pro', label: 'Pro · Personal', selected: false, limitReached: false },
            ],
          }}
          onPick={ignore}
          onClose={ignore}
        />
      }
    >
      <UserMessage>Can you split the token refresh out of the login screen?</UserMessage>
      <Text variant="body">
        Sure. I’ll move the refresh into its own hook and keep the screen presentational.
      </Text>
    </SessionScreen>
  );
}

import { EngineSwitcherSheet } from '../../components/session/SessionSwitchers';
import { Text } from '../../components/ui';
import { ignore, SessionScreen, UserMessage } from '../managed-ai-accounts/parts';

const models = ['verity/openai/gpt-oss-120b'];

export default function SwitchModel() {
  return (
    <SessionScreen
      chip="GPT OSS 120B · DeepInfra"
      overlay={
        <EngineSwitcherSheet
          loading={false}
          error={undefined}
          models={models}
          modelOrder={models}
          moreModels={[]}
          selected={models[0]}
          busy={false}
          rateLimitNotice={null}
          accounts={{
            engine: 'OpenCode',
            items: [
              {
                id: 'deepinfra',
                label: 'DeepInfra · Personal',
                selected: true,
                limitReached: false,
              },
              {
                id: 'openrouter',
                label: 'OpenRouter · Personal',
                selected: false,
                limitReached: false,
              },
              {
                id: 'experiential',
                label: 'Experiential Labs · Managed',
                selected: false,
                limitReached: false,
              },
            ],
          }}
          onPick={ignore}
          onClose={ignore}
        />
      }
    >
      <UserMessage>Can you check the mobile layout?</UserMessage>
      <Text variant="body">I checked the account list and the model picker.</Text>
    </SessionScreen>
  );
}

import { EngineSwitcherSheet } from '../../components/session/SessionSwitchers';
import { Text } from '../../components/ui';
import { ignore, SessionScreen, UserMessage } from '../managed-ai-accounts/parts';

const providerGroups = [
  {
    prefix: 'verity-00000000-0000-4000-8000-000000000001/',
    label: 'DeepInfra · Personal',
    isDefault: true,
  },
  {
    prefix: 'verity-00000000-0000-4000-8000-000000000002/',
    label: 'OpenRouter · Personal',
    isDefault: false,
  },
  {
    prefix: 'verity-00000000-0000-4000-8000-000000000003/',
    label: 'Experiential Labs · Managed',
    isDefault: false,
  },
];
const models = providerGroups.map(({ prefix }) => `${prefix}openai/gpt-oss-120b`);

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
          accounts={{ engine: 'OpenCode', items: [], openCodeGroups: providerGroups }}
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

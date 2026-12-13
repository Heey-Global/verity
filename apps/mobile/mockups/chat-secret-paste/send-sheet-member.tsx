import { PastedSecretSendSheet } from '../../components/composer/PastedSecretGuard';
import { ignore, PASTED, SessionScreen } from './parts';

/** The same question for someone without Manage: only a warning, no storing. */
export default function SendSheetMemberMockup() {
  return (
    <SessionScreen
      manage={false}
      overlay={
        <PastedSecretSendSheet
          secret={PASTED}
          canStore={false}
          onStore={ignore}
          onRemove={ignore}
          onSendAnyway={ignore}
          onEdit={ignore}
        />
      }
    />
  );
}

import { PastedSecretSendSheet } from '../../components/composer/PastedSecretGuard';
import { ignore, PASTED, SessionScreen } from './parts';

/** Send pressed with the key still in the message, by someone with Manage. */
export default function SendSheetMockup() {
  return (
    <SessionScreen
      overlay={
        <PastedSecretSendSheet
          secret={PASTED}
          canStore
          onStore={ignore}
          onRemove={ignore}
          onSendAnyway={ignore}
          onEdit={ignore}
        />
      }
    />
  );
}

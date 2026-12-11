import { ConfirmSheet } from '../../components/ui';
import { ignore } from '../secret-safe/parts';
import { ApprovalsScreen, ipad, iphone } from './parts';

export default function Remove() {
  return (
    <ApprovalsScreen
      devices={[{ ...iphone, current: true }, ipad]}
      removable
      footnote="Lost a device? Remove it here. The last device cannot be removed."
    >
      <ConfirmSheet
        visible
        title="Remove Holger's iPad?"
        message="It can no longer approve protected secrets. You confirm with Face ID."
        confirmLabel="Remove"
        destructive
        onConfirm={ignore}
        onCancel={ignore}
      />
    </ApprovalsScreen>
  );
}

import { ConfirmSheet } from '../../components/ui';
import { ignore } from '../secret-safe/parts';
import { ApprovalCard } from './parts';

/** iPhone, first protected secret: "Allow once" asks once to use this device. */
export default function FirstAllow() {
  return (
    <ApprovalCard>
      <ConfirmSheet
        visible
        title="Use this iPhone to approve secrets?"
        message="Protected secrets are then used only after you allow them here with Face ID. Your other devices get a notice."
        confirmLabel="Continue"
        onConfirm={ignore}
        onCancel={ignore}
      />
    </ApprovalCard>
  );
}

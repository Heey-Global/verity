import { ConfirmSheet } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

export default function Mockup() {
  return (
    <ConfirmSheet
      visible
      title="Approve secrets for Shop Preview?"
      message={
        'Command: npm run dev\nWorking directory: apps/shop\n\nSTRIPE_SECRET_KEY → api.stripe.com (placeholder)\n\nApprove one start, with secret access for up to 12 hours.'
      }
      confirmLabel="Approve with Face ID"
      onConfirm={ignore}
      onCancel={ignore}
    />
  );
}

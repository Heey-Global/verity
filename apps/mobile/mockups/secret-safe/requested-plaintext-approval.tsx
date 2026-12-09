import { ApprovalPreview, stripeRun } from './destination-approval';

export default function RequestedPlaintextApproval() {
  return (
    <ApprovalPreview
      request={stripeRun([
        { reference: 'STRIPE_SECRET_KEY', delivery: 'plaintext', reason: 'requested' },
      ])}
    />
  );
}

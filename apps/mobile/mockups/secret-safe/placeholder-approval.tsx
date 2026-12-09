import { ApprovalPreview, stripePlaceholder, stripeRun } from './destination-approval';

export default function PlaceholderApproval() {
  return <ApprovalPreview request={stripeRun([stripePlaceholder])} onceOnly={false} />;
}

import { Row } from '../../components/ui';
import { ApprovalPreview, stripeCommand } from './destination-approval';

export default function PlaceholderApproval() {
  return (
    <ApprovalPreview
      request={stripeCommand}
      details={
        <Row
          leading={{ icon: 'shield' }}
          title="Placeholder → api.stripe.com"
          subtitle="The program gets a placeholder. Verity sends the secret only to this host."
        />
      }
    />
  );
}

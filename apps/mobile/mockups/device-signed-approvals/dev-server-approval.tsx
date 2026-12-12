import { Row } from '../../components/ui';
import { ApprovalPreview, stripePlaceholder } from '../secret-safe/destination-approval';

const secretAlias = 'STRIPE_SECRET_KEY';

export default function DevServerApprovalMockup() {
  return (
    <ApprovalPreview
      allowLabel="Approve with Face ID"
      title="Start Shop Preview"
      request={{
        tool: 'verity_secret_run',
        input: {
          command: ['npm', 'run', 'dev'],
          secrets: [{ secretAlias, env: secretAlias }],
          secretDelivery: [stripePlaceholder],
        },
        secretSource: { project: '', config: '', builtin: true },
      }}
      details={
        <Row
          leading={{ icon: 'clock' }}
          title="Starts and restarts for 12 hours"
          subtitle="In apps/shop, then Face ID asks again"
        />
      }
    />
  );
}

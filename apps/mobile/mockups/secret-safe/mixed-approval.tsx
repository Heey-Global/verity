import { ApprovalPreview, stripePlaceholder, stripeRun } from './destination-approval';

export default function MixedApproval() {
  const request = stripeRun(
    [
      stripePlaceholder,
      { reference: 'DATABASE_PASSWORD', delivery: 'plaintext', reason: 'no_destinations' },
    ],
    [
      { secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_SECRET_KEY' },
      { secretAlias: 'DATABASE_PASSWORD', env: 'PGPASSWORD' },
    ],
  );
  return (
    <ApprovalPreview
      request={{
        ...request,
        input: { ...(request.input as object), command: ['npm', 'run', 'sync:billing'] },
      }}
    />
  );
}

import { ApprovalPreview } from './destination-approval';

export default function PlaintextApproval() {
  return (
    <ApprovalPreview
      request={{
        tool: 'verity_secret_run',
        input: {
          command: ['psql', '-c', 'SELECT 1'],
          secrets: [{ secretAlias: 'DATABASE_PASSWORD', env: 'PGPASSWORD' }],
          secretDelivery: [
            { reference: 'DATABASE_PASSWORD', delivery: 'plaintext', reason: 'no_destinations' },
          ],
        },
        secretSource: { project: '', config: '', builtin: true },
      }}
    />
  );
}

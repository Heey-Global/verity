import { HintBox } from '../../components/ui';
import { ApprovalPreview } from './destination-approval';

export default function PlaintextApproval() {
  return (
    <ApprovalPreview
      allowLabel="Allow plaintext once"
      request={{
        tool: 'verity_secret_run',
        input: {
          command: ['psql', '-c', 'SELECT 1'],
          secrets: [{ secretAlias: 'DATABASE_PASSWORD', env: 'PGPASSWORD' }],
        },
        secretSource: { project: '', config: '', builtin: true },
      }}
      details={
        <HintBox
          title="Allow plaintext access?"
          message="The program receives the actual secret value and can read, copy, or save it."
        />
      }
    />
  );
}

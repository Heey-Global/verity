import { ConfirmSheet } from '../../components/ui';
import { ProjectSecrets, ignore } from './parts';

export default function DeleteSecretMockup() {
  return (
    <ProjectSecrets
      sheet={
        <ConfirmSheet
          visible
          title="Delete STRIPE_SECRET_KEY?"
          message="Agents in Shop and Website can no longer use it. The value cannot be recovered."
          confirmLabel="Delete"
          destructive
          onConfirm={ignore}
          onCancel={ignore}
        />
      }
    />
  );
}

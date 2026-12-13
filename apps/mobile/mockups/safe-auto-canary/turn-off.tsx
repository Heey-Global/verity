import { ConfirmSheet } from '../../components/ui';
import { ignore } from '../secret-safe/parts';
import { SecretsWithCanary } from './parts';

export default function TurnOffMockup() {
  return (
    <SecretsWithCanary
      shared={false}
      sheet={
        <ConfirmSheet
          visible
          title="Turn off the trap?"
          message="Verity removes STRIPE_BACKUP_KEY. You confirm with Face ID."
          confirmLabel="Turn off"
          destructive
          onConfirm={ignore}
          onCancel={ignore}
        />
      }
    />
  );
}

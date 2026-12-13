import { ConfirmSheet } from '../../components/ui';
import { ignore } from '../secret-safe/parts';
import { SecretsWithStop } from './parts';

export default function ResumeConfirmMockup() {
  return (
    <SecretsWithStop
      stop={{ kind: 'canary' }}
      sheet={
        <ConfirmSheet
          visible
          title="Resume all secrets?"
          message="Agents can use this project's secrets again. Find out first why an agent reached for STRIPE_BACKUP_KEY, and replace any secret it may have seen. You confirm with Face ID."
          confirmLabel="Resume"
          onConfirm={ignore}
          onCancel={ignore}
        />
      }
    />
  );
}

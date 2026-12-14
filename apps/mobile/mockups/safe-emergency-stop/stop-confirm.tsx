import { ConfirmSheet } from '../../components/ui';
import { ignore } from '../secret-safe/parts';
import { SecretsWithStop } from './parts';

export default function StopConfirmMockup() {
  return (
    <SecretsWithStop
      stop={{ kind: 'running' }}
      sheet={
        <ConfirmSheet
          visible
          title="Stop all secrets?"
          message="Agents get no secret from now on, not even with an approval. Resuming needs Face ID."
          confirmLabel="Stop"
          destructive
          onConfirm={ignore}
          onCancel={ignore}
        />
      }
    />
  );
}

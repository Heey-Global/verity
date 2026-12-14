import { ConfirmSheet } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

export default function Mockup() {
  return (
    <ConfirmSheet
      visible
      title="Stop secrets for Shop?"
      message={
        'The Safe revokes active placeholders and blocks secret use and imports for Shop. Resuming requires a registered device.'
      }
      confirmLabel="Stop project secrets"
      destructive
      onConfirm={ignore}
      onCancel={ignore}
    />
  );
}

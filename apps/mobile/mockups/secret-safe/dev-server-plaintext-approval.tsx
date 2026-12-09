import { managedServerSecretDescription } from '../../components/project/managedServerApproval';
import { ConfirmSheet } from '../../components/ui';
import { ignore } from './parts';

// The native dialog's text, built by the same function the app uses for it.
const secrets = managedServerSecretDescription(
  {
    command: 'npm run dev',
    workdir: '.',
    secretBindings: [
      { secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_SECRET_KEY' },
      { secretAlias: 'DATABASE_PASSWORD', env: 'PGPASSWORD' },
    ],
    providerSnapshot: {
      provider: 'doppler',
      project: 'Verity',
      config: 'Shop',
      sources: [
        { project: 'Verity', config: 'STRIPE_SECRET_KEY', connectionId: 'verity-safe' },
        { project: 'Verity', config: 'DATABASE_PASSWORD', connectionId: 'verity-safe' },
      ],
    },
  },
  [
    { reference: 'STRIPE_SECRET_KEY', delivery: 'placeholder', destinations: ['api.stripe.com'] },
    { reference: 'DATABASE_PASSWORD', delivery: 'plaintext', reason: 'no_destinations' },
  ],
);

export default function DevServerPlaintextApproval() {
  return (
    <ConfirmSheet
      visible
      title="Allow Shop on your network?"
      message={`It runs:\n\nnpm run dev${secrets}\n\nAnyone on your network can open it while it runs.`}
      confirmLabel="Allow plaintext"
      onConfirm={ignore}
      onCancel={ignore}
    />
  );
}

import { uniqueSecretName } from '@verity/mobile';

import { SecretValueSheet } from '../../components/settings/SafeSecretParts';
import { ignore, PASTED, SessionScreen, TARGET } from './parts';

// No device key store in a mockup: the Safe's key counts as unchanged.
const keyUnchanged = async () => false;

/** "Save as secret": the existing add sheet, filled with the suggested name and the value. */
export default function AddSecretMockup() {
  return (
    <SessionScreen
      overlay={
        <SecretValueSheet
          client={TARGET.client}
          projectId={TARGET.projectId}
          viewerId={TARGET.viewerId}
          offerUsage={TARGET.offerUsage}
          visible
          initialName={uniqueSecretName(PASTED.suggestedName, TARGET.names)}
          initialValue={PASTED.value}
          onClose={ignore}
          onSaved={ignore}
          checkKey={keyUnchanged}
        />
      }
    />
  );
}
